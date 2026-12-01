import {
  backupRestoreSchema,
  type BackupRestorePreview,
  type BackupRestoreRequest,
  type BackupRestoreResult,
} from '@digital-worker/contracts';
import { PlatformError, type Catalog } from '../../domain/index.js';
import type {
  BackupRecoveryStore,
  FactoryResetBackup,
  PlatformStore,
  PreparedResetBackup,
} from '../../ports/index.js';
import type { ManagementSettings } from '../settings.js';
import type { AgentPlatform } from '../platform.js';
import type { SkillManagement } from '../skills/management.js';
import type { McpManagement } from '../mcp/management.js';

export class BackupRestore {
  private stopped = false;
  constructor(
    private settings: ManagementSettings,
    private platform: AgentPlatform,
    private store: PlatformStore,
    private skills: SkillManagement,
    private mcp: McpManagement,
    private archives: FactoryResetBackup,
    private backups: BackupRecoveryStore,
    private catalog: Catalog,
  ) {}
  list() {
    return this.backups.list();
  }
  async preview(id: string): Promise<BackupRestorePreview> {
    const backup = await this.backups.open(id);
    try {
      const current = this.settings.snapshot(),
        stats = await this.store.resetStatistics();
      const canRestore = !this.stopped && !this.platform.isMaintaining() && stats.pendingRuns === 0;
      return {
        backup: backup.summary,
        backupVersion: backup.version,
        revisions: {
          workers: current.workers.revision,
          skills: current.skills.revision,
          mcp: current.mcp.revision,
        },
        current: {
          workers: current.workers.entries.length,
          skills: current.skills.entries.length,
          mcp: current.mcp.entries.length,
          ...stats,
        },
        canRestore,
        unavailableReason: canRestore ? null : '有活动/排队任务或维护操作，请结束后再恢复备份。',
      };
    } finally {
      await backup.close();
    }
  }
  execute(input: BackupRestoreRequest): Promise<BackupRestoreResult> {
    return this.settings.run(async () => {
      if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
      input = backupRestoreSchema.parse(input);
      const current = this.settings.snapshot();
      if (
        current.workers.revision !== input.expectedRevisions.workers ||
        current.skills.revision !== input.expectedRevisions.skills ||
        current.mcp.revision !== input.expectedRevisions.mcp
      )
        throw new PlatformError('RESTORE_REVISION_CONFLICT', '配置已变化，请重新预览恢复范围', 409);
      return this.platform.withMaintenance(async () => {
        const stats = await this.store.resetStatistics();
        if (
          stats.sessions !== input.expectedStatistics.sessions ||
          stats.tasks !== input.expectedStatistics.tasks ||
          stats.uploads !== input.expectedStatistics.uploads
        )
          throw new PlatformError(
            'RESTORE_PREVIEW_CHANGED',
            '数据数量已变化，请重新预览恢复范围',
            409,
          );
        const source = await this.backups.open(input.backupId);
        try {
          if (source.version !== input.backupVersion)
            throw new PlatformError('BACKUP_CHANGED', '备份内容已变化，请重新选择备份', 409);
          const next = structuredClone(source.state);
          for (const key of ['workers', 'skills', 'mcp'] as const)
            next[key].revision = Math.max(current[key].revision, next[key].revision) + 1;
          for (const entry of next.mcp.entries) entry.configurationRevision = next.mcp.revision;
          const skills = this.skills.prepareReplacement(next.skills);
          const mcp = await this.mcp.prepareReplacement(
            next.mcp,
            next.workers.entries.map((worker) => worker.id),
          );
          let archive: PreparedResetBackup | undefined,
            committed = false;
          try {
            const publish = this.platform.prepareConfiguration(
              {
                ...this.catalog,
                skills: [],
                workers: next.workers.entries,
                policies: this.catalog.policies.map((policy) => ({
                  ...policy,
                  allowedToolIds: policy.allowedToolIds.filter((id) => !id.startsWith('mcp_')),
                })),
              },
              skills.entries,
              mcp.entries,
            );
            archive = await this.archives.prepare('backup');
            await source.install(archive.id);
            await source.commit(next, input, archive.id);
            committed = true;
            this.settings.publishRestored(next);
            publish();
            skills.publish();
            mcp.publish();
            await mcp.closePrevious();
            await archive.complete();
            return { restoredBackupId: input.backupId, safetyBackupId: archive.id };
          } catch (error) {
            if (committed || (archive && source.wasCommitted(archive.id))) {
              if (!committed) await mcp.discard();
              throw new PlatformError(
                'RESET_RECOVERY_REQUIRED',
                `备份已恢复，请重启服务完成文件整理。操作编号：${archive!.id}`,
                503,
              );
            }
            await mcp.discard();
            if (archive) {
              try {
                await archive.rollback();
              } catch {
                throw new PlatformError(
                  'RESET_RECOVERY_REQUIRED',
                  `备份恢复未提交，请重启服务恢复原文件。操作编号：${archive.id}`,
                  503,
                );
              }
            }
            throw error;
          }
        } finally {
          try {
            await source.close();
          } catch {
            throw new PlatformError(
              'RESET_RECOVERY_REQUIRED',
              '恢复暂存清理未完成，请重启服务完成整理',
              503,
            );
          }
        }
      });
    });
  }
  async close() {
    this.stopped = true;
    await this.settings.run(async () => {});
  }
}
