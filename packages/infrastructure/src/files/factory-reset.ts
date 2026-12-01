import { mkdir, lstat, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FactoryResetMode } from '@digital-worker/contracts';
import { treeVersion } from './backup-files.js';
import {
  PlatformError,
  type FactoryResetBackup,
  type PreparedResetBackup,
} from '@digital-worker/core';

const idSchema = z.string().regex(/^factory-reset-[0-9TZ-]+-[a-f0-9-]{36}$/);
const keySchema = z.enum(['uploads', 'workspaces', 'management', 'skills', 'mcp']);
type Key = z.infer<typeof keySchema>;
const journalSchema = z
  .object({
    id: idSchema,
    retainBackup: z.boolean().default(true),
    restoredFiles: z.object({ uploads: z.string(), workspaces: z.string() }).strict().optional(),
    status: z.enum(['prepared', 'completed', 'rolled-back']),
    moves: z.array(z.object({ key: keySchema, existed: z.boolean() }).strict()).length(5),
  })
  .strict();
type Journal = z.infer<typeof journalSchema>;
async function exists(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export class LocalFactoryResetBackup implements FactoryResetBackup {
  private sources: Record<Key, string>;
  private root: string;
  private pendingRoot: string;
  constructor(
    dataDir: string,
    uploadRoot: string,
    workspaceRoot: string,
    private saveDatabase: (path: string) => Promise<void>,
    private lastResetId: () => string | null,
  ) {
    this.root = resolve(dataDir, 'backups');
    this.pendingRoot = resolve(dataDir, 'reset-pending');
    this.sources = {
      uploads: resolve(uploadRoot),
      workspaces: resolve(workspaceRoot),
      management: resolve(dataDir, 'management-settings.json'),
      skills: resolve(dataDir, 'skill-settings.json'),
      mcp: resolve(dataDir, 'mcp-settings.json'),
    };
  }
  private directory(journal: Journal) {
    return join(journal.retainBackup ? this.root : this.pendingRoot, journal.id);
  }
  private target(journal: Journal, key: Key) {
    const names: Record<Key, string> = {
      uploads: 'uploads',
      workspaces: 'workspaces',
      management: 'management-settings.json',
      skills: 'skill-settings.json',
      mcp: 'mcp-settings.json',
    };
    return join(
      this.directory(journal),
      key === 'uploads' || key === 'workspaces' ? names[key] : 'legacy/' + names[key],
    );
  }
  private async writeJournal(journal: Journal) {
    const path = join(this.directory(journal), 'reset-journal.json');
    const temporary = path + '.' + randomUUID() + '.tmp';
    await writeFile(temporary, JSON.stringify(journal, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    await rename(temporary, path);
  }
  private async currentJournal(journal: Journal) {
    const current = journalSchema.parse(
      JSON.parse(await readFile(join(this.directory(journal), 'reset-journal.json'), 'utf8')),
    );
    if (current.id !== journal.id || current.retainBackup !== journal.retainBackup)
      throw new Error('Reset journal identity changed');
    return current;
  }
  private async restore(journal: Journal) {
    for (const move of [...journal.moves].reverse()) {
      const target = this.target(journal, move.key);
      const source = this.sources[move.key];
      const archive = await exists(target);
      let current = await exists(source);
      const directory = move.key === 'uploads' || move.key === 'workspaces';
      if (directory && journal.restoredFiles && (archive || !move.existed) && current) {
        if (current.isSymbolicLink() || !current.isDirectory())
          throw new Error('Restore path changed');
        if ((await readdir(source)).length) {
          const key = move.key as 'uploads' | 'workspaces';
          if ((await treeVersion(source)) !== journal.restoredFiles[key])
            throw new Error('Restored files changed');
          const discard = join(this.directory(journal), 'restore-discarded');
          await mkdir(discard, { recursive: true, mode: 0o700 });
          await rename(source, join(discard, key));
          current = null;
        }
      }
      if (archive) {
        if (archive.isSymbolicLink() || (directory ? !archive.isDirectory() : !archive.isFile()))
          throw new Error('Archive path has changed');
        if (current) {
          if (!directory || current.isSymbolicLink() || !current.isDirectory())
            throw new Error('Active path has changed');
          await rmdir(source); // Only remove empty replacement directories; never overwrite new files.
        }
        await rename(target, source);
      } else if (!move.existed && directory && current) {
        await rmdir(source);
      } else if (move.existed && !current) throw new Error('Original path and archive are missing');
    }
    await this.writeJournal({ ...journal, status: 'rolled-back' });
    if (!journal.retainBackup) await this.removePending(journal);
  }
  async archive(id: string) {
    idSchema.parse(id);
    const root = await exists(this.root),
      directory = join(this.root, id);
    const info = await exists(directory);
    if (
      !root?.isDirectory() ||
      root.isSymbolicLink() ||
      !info?.isDirectory() ||
      info.isSymbolicLink()
    )
      throw new PlatformError('BACKUP_NOT_FOUND', '备份不存在或目录无效', 404);
    const journalInfo = await exists(join(directory, 'reset-journal.json'));
    if (!journalInfo?.isFile() || journalInfo.isSymbolicLink())
      throw new PlatformError('BACKUP_UNAVAILABLE', '备份恢复记录无效', 409);
    const journal = journalSchema.parse(
      JSON.parse(await readFile(join(directory, 'reset-journal.json'), 'utf8')),
    );
    if (
      journal.id !== id ||
      !journal.retainBackup ||
      journal.status !== 'completed' ||
      new Set(journal.moves.map((m) => m.key)).size !== 5
    )
      throw new PlatformError('BACKUP_UNAVAILABLE', '仅可恢复完整且已完成的备份', 409);
    return { directory, journal };
  }
  async installRestore(id: string, directories: { uploads: string; workspaces: string }) {
    idSchema.parse(id);
    const root = await exists(this.root),
      directory = await exists(join(this.root, id));
    if (
      !root?.isDirectory() ||
      root.isSymbolicLink() ||
      !directory?.isDirectory() ||
      directory.isSymbolicLink()
    )
      throw new Error('Restore archive directory changed');
    const path = join(this.root, id, 'reset-journal.json');
    const journal = journalSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    if (journal.id !== id || journal.status !== 'prepared' || !journal.retainBackup)
      throw new Error('Invalid restore operation');
    journal.restoredFiles = {
      uploads: await treeVersion(directories.uploads),
      workspaces: await treeVersion(directories.workspaces),
    };
    await this.writeJournal(journal);
    for (const key of ['uploads', 'workspaces'] as const) {
      await rmdir(this.sources[key]);
      await rename(directories[key], this.sources[key]);
    }
  }
  private async removePending(journal: Journal) {
    const root = await exists(this.pendingRoot);
    const directory = this.directory(journal);
    const info = await exists(directory);
    if (
      journal.retainBackup ||
      !root?.isDirectory() ||
      root.isSymbolicLink() ||
      !info?.isDirectory() ||
      info.isSymbolicLink()
    )
      throw new Error('Invalid reset staging directory');
    // Keep the completed journal until all staged data is gone so interrupted
    // cleanup can resume at startup without leaving an untracked data archive.
    for (const entry of await readdir(directory))
      if (entry !== 'reset-journal.json')
        await rm(join(directory, entry), { recursive: true, force: true });
    await rm(join(directory, 'reset-journal.json'));
    await rmdir(directory);
  }
  private async complete(journal: Journal) {
    await this.writeJournal({ ...journal, status: 'completed' });
    if (!journal.retainBackup) await this.removePending(journal);
  }
  async recover() {
    for (const [pathRoot, retainBackup] of [
      [this.root, true],
      [this.pendingRoot, false],
    ] as const) {
      const root = await exists(pathRoot);
      if (!root) continue;
      if (root.isSymbolicLink() || !root.isDirectory())
        throw new PlatformError('RESET_BACKUP_FAILED', '重置恢复目录无效，数据未重置', 500);
      const entries = await readdir(pathRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!idSchema.safeParse(entry.name).success) continue;
        try {
          if (!entry.isDirectory() || entry.isSymbolicLink())
            throw new Error('Invalid reset directory');
          const path = join(pathRoot, entry.name, 'reset-journal.json');
          if (!(await exists(path))) {
            if (!retainBackup) {
              // No journal means prepare has not moved any source files, or
              // completed cleanup has already removed its last journal.
              const directory = join(pathRoot, entry.name);
              const legacy = join(directory, 'legacy');
              if (await exists(legacy)) await rmdir(legacy);
              for (const temporary of await readdir(directory, { withFileTypes: true })) {
                if (
                  !/^reset-journal\.json\.[a-f0-9-]{36}\.tmp$/.test(temporary.name) ||
                  !temporary.isFile()
                )
                  throw new Error('Unexpected staging content without journal');
                await rm(join(directory, temporary.name));
              }
              await rmdir(directory);
            }
            continue;
          }
          const journal = journalSchema.parse(JSON.parse(await readFile(path, 'utf8')));
          if (
            journal.id !== entry.name ||
            journal.retainBackup !== retainBackup ||
            new Set(journal.moves.map((move) => move.key)).size !== 5
          )
            throw new Error('Invalid journal');
          if (journal.status === 'prepared') {
            if (this.lastResetId() === journal.id) await this.complete(journal);
            else await this.restore(journal);
          } else if (!retainBackup) await this.removePending(journal);
        } catch {
          throw new PlatformError(
            'RESET_RECOVERY_REQUIRED',
            `重置恢复未完成，请检查恢复记录并重启服务。操作编号：${entry.name}`,
            503,
          );
        }
      }
    }
  }
  async prepare(mode: FactoryResetMode = 'backup'): Promise<PreparedResetBackup> {
    await this.recover();
    const journal: Journal = {
      id: 'factory-reset-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID(),
      retainBackup: mode === 'backup',
      status: 'prepared',
      moves: [],
    };
    try {
      for (const key of Object.keys(this.sources) as Key[]) {
        const info = await exists(this.sources[key]);
        const directory = key === 'uploads' || key === 'workspaces';
        if (info && (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile())))
          throw new Error('Unexpected data path');
        journal.moves.push({ key, existed: Boolean(info) });
      }
      await mkdir(join(this.directory(journal), 'legacy'), { recursive: true, mode: 0o700 });
      await this.writeJournal(journal);
      if (journal.retainBackup)
        await this.saveDatabase(join(this.directory(journal), 'platform.sqlite'));
      for (const move of journal.moves) {
        if (move.existed) await rename(this.sources[move.key], this.target(journal, move.key));
        if (move.key === 'uploads' || move.key === 'workspaces')
          await mkdir(this.sources[move.key], { mode: 0o700 });
      }
    } catch (error) {
      if (
        journal.moves.length === 5 &&
        (await exists(join(this.directory(journal), 'reset-journal.json')))
      ) {
        try {
          await this.restore(journal);
        } catch {
          throw new PlatformError(
            'RESET_RECOVERY_REQUIRED',
            `文件整理失败，请重启服务恢复原文件。操作编号：${journal.id}`,
            503,
          );
        }
      }
      if (error instanceof PlatformError) throw error;
      throw new PlatformError(
        journal.retainBackup ? 'RESET_BACKUP_FAILED' : 'RESET_PREPARATION_FAILED',
        journal.retainBackup ? '无法生成恢复备份，数据未重置' : '无法准备重置文件，数据未重置',
        500,
      );
    }
    return {
      id: journal.id,
      rollback: async () => this.restore(await this.currentJournal(journal)),
      complete: async () => this.complete(await this.currentJournal(journal)),
    };
  }
}
