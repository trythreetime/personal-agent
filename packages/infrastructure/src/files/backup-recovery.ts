import { cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { backupIdSchema, type BackupSummary } from '@digital-worker/contracts';
import {
  PlatformError,
  type BackupRecoveryStore,
  type Catalog,
  type RestorableBackup,
} from '@digital-worker/core';
import { SqlitePlatformStore } from '../database/store.js';
import { LocalFactoryResetBackup } from './factory-reset.js';
import { pathInfo, treeVersion } from './backup-files.js';

export class LocalBackupRecovery implements BackupRecoveryStore {
  private backupRoot: string;
  private stagingRoot: string;
  constructor(
    dataDir: string,
    private archives: LocalFactoryResetBackup,
    private store: SqlitePlatformStore,
    private catalog: Pick<Catalog, 'models' | 'policies'>,
  ) {
    this.backupRoot = resolve(dataDir, 'backups');
    this.stagingRoot = resolve(dataDir, 'restore-staging');
  }
  async recoverStaging() {
    const root = await pathInfo(this.stagingRoot);
    if (!root) return;
    if (!root.isDirectory() || root.isSymbolicLink())
      throw new PlatformError('RESET_RECOVERY_REQUIRED', '备份恢复暂存目录无效，请核对后重启', 503);
    for (const entry of await readdir(this.stagingRoot, { withFileTypes: true })) {
      if (!/^restore-[A-Za-z0-9]+$/.test(entry.name)) continue;
      if (!entry.isDirectory() || entry.isSymbolicLink())
        throw new PlatformError(
          'RESET_RECOVERY_REQUIRED',
          '备份恢复暂存内容无效，请核对后重启',
          503,
        );
      await rm(join(this.stagingRoot, entry.name), { recursive: true });
    }
  }
  async list(): Promise<BackupSummary[]> {
    const root = await pathInfo(this.backupRoot);
    if (!root) return [];
    if (!root.isDirectory() || root.isSymbolicLink())
      throw new PlatformError('BACKUP_UNAVAILABLE', '备份目录无效', 409);
    const items: BackupSummary[] = [];
    for (const entry of (await readdir(this.backupRoot)).sort().reverse()) {
      if (!backupIdSchema.safeParse(entry).success) continue;
      try {
        const backup = await this.open(entry);
        try {
          items.push(backup.summary);
        } finally {
          await backup.close();
        }
      } catch {
        items.push({
          id: entry,
          createdAt: this.createdAt(entry),
          counts: null,
          available: false,
          unavailableReason: '备份不完整、已回滚或内容无效，无法恢复。',
        });
      }
    }
    return items;
  }
  private createdAt(id: string) {
    return id.slice(14, -37).replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z');
  }
  async open(id: string): Promise<RestorableBackup> {
    backupIdSchema.parse(id);
    let staging: string | undefined;
    let database: SqlitePlatformStore | undefined;
    try {
      const { directory, journal } = await this.archives.archive(id);
      const before = await treeVersion(directory);
      const databaseInfo = await pathInfo(join(directory, 'platform.sqlite'));
      if (!databaseInfo?.isFile() || databaseInfo.isSymbolicLink())
        throw new Error('Backup database missing');
      const root = await pathInfo(this.stagingRoot);
      if (root && (!root.isDirectory() || root.isSymbolicLink()))
        throw new Error('Staging root invalid');
      await mkdir(this.stagingRoot, { recursive: true, mode: 0o700 });
      staging = await mkdtemp(join(this.stagingRoot, 'restore-'));
      const databasePath = join(staging, 'platform.sqlite');
      await cp(join(directory, 'platform.sqlite'), databasePath, {
        errorOnExist: true,
        force: false,
      });
      const directories = {
        uploads: join(staging, 'uploads'),
        workspaces: join(staging, 'workspaces'),
      };
      for (const key of ['uploads', 'workspaces'] as const) {
        const existed = journal.moves.find((move) => move.key === key)!.existed;
        if (existed) {
          const source = join(directory, key),
            info = await pathInfo(source);
          if (!info?.isDirectory() || info.isSymbolicLink())
            throw new Error('Backup files missing');
          await cp(source, directories[key], { recursive: true, errorOnExist: true, force: false });
          if ((await treeVersion(source)) !== (await treeVersion(directories[key])))
            throw new Error('Backup files changed');
        } else {
          if (await pathInfo(join(directory, key))) throw new Error('Unexpected archived files');
          await mkdir(directories[key], { mode: 0o700 });
        }
      }
      if (
        !(await pathInfo(databasePath))?.isFile() ||
        (await pathInfo(databasePath))!.isSymbolicLink()
      )
        throw new Error('Invalid database copy');
      if (
        !Buffer.from(await readFile(databasePath)).equals(
          await readFile(join(directory, 'platform.sqlite')),
        ) ||
        before !== (await treeVersion(directory))
      )
        throw new PlatformError('BACKUP_CHANGED', '备份内容已变化，请重新选择备份', 409);
      database = new SqlitePlatformStore(databasePath);
      const uploads = database.inspectBackup();
      const state = await database.managementSettings(this.catalog).load();
      if (!state) throw new Error('Backup configuration not initialized');
      const stats = await database.resetStatistics();
      if (stats.pendingRuns) throw new Error('Backup has unfinished tasks');
      for (const upload of uploads) {
        if (!/^[a-f0-9-]{36}$/.test(upload.storageKey)) throw new Error('Invalid stored file key');
        const content = await readFile(join(directories.uploads, upload.storageKey));
        if (
          content.byteLength !== upload.size ||
          createHash('sha256').update(content).digest('hex') !== upload.hash
        )
          throw new Error('Uploaded file damaged');
      }
      database.close();
      database = undefined;
      const summary: BackupSummary = {
        id,
        createdAt: this.createdAt(id),
        available: true,
        unavailableReason: null,
        counts: {
          workers: state.workers.entries.length,
          skills: state.skills.entries.length,
          mcp: state.mcp.entries.length,
          ...stats,
        },
      };
      const preparedPath = staging;
      return {
        summary,
        version: before,
        wasCommitted: (operationId) => this.store.lastResetId() === operationId,
        state,
        install: (operationId) => this.archives.installRestore(operationId, directories),
        commit: (next, expected, operationId) =>
          this.store.restoreBackup(databasePath, next, expected, operationId, this.catalog),
        close: () => rm(preparedPath, { recursive: true, force: true }),
      };
    } catch (error) {
      database?.close();
      if (staging) await rm(staging, { recursive: true, force: true });
      if (error instanceof PlatformError) throw error;
      throw new PlatformError(
        'BACKUP_UNAVAILABLE',
        '备份不完整、损坏或版本不受支持，当前数据未变更',
        409,
      );
    }
  }
}
