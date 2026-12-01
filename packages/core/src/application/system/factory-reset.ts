import {
  factoryResetSchema,
  type FactoryResetRequest,
  type FactoryResetPreview,
  type FactoryResetResult,
} from '@digital-worker/contracts';
import { PlatformError, type Catalog } from '../../domain/index.js';
import type { FactoryResetBackup, ManagementState, PlatformStore } from '../../ports/index.js';
import type { AgentPlatform } from '../platform.js';
import type { ManagementSettings } from '../settings.js';
import type { McpManagement } from '../mcp/management.js';
import type { SkillManagement } from '../skills/management.js';

export class FactoryReset {
  private stopped = false;
  constructor(
    private settings: ManagementSettings,
    private platform: AgentPlatform,
    private store: PlatformStore,
    private skills: SkillManagement,
    private mcp: McpManagement,
    private backup: FactoryResetBackup,
    private defaults: ManagementState,
    private catalog: Catalog,
  ) {}
  async preview(): Promise<FactoryResetPreview> {
    const state = this.settings.snapshot();
    const stats = await this.store.resetStatistics();
    const canReset = !this.stopped && !this.platform.isMaintaining() && stats.pendingRuns === 0;
    return {
      revisions: {
        workers: state.workers.revision,
        skills: state.skills.revision,
        mcp: state.mcp.revision,
      },
      current: {
        workers: state.workers.entries.length,
        skills: state.skills.entries.length,
        mcp: state.mcp.entries.length,
        ...stats,
      },
      defaults: {
        workers: this.defaults.workers.entries.length,
        skills: this.defaults.skills.entries.length,
        mcp: this.defaults.mcp.entries.length,
      },
      canReset,
      unavailableReason: canReset ? null : '有活动/排队任务或维护操作，请结束后再恢复出厂设置。',
    };
  }
  execute(input: FactoryResetRequest): Promise<FactoryResetResult> {
    return this.settings.run(async () => {
      if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
      input = factoryResetSchema.parse(input);
      const current = this.settings.snapshot();
      if (
        Object.entries(input.expectedRevisions).some(
          ([key, revision]) => current[key as keyof ManagementState].revision !== revision,
        )
      )
        throw new PlatformError(
          'RESET_REVISION_CONFLICT',
          '配置已发生变化，请刷新重置范围后重新确认',
          409,
        );
      return this.platform.withMaintenance(async () => {
        const stats = await this.store.resetStatistics();
        if (
          Object.entries(input.expectedStatistics).some(
            ([key, count]) => stats[key as keyof typeof input.expectedStatistics] !== count,
          )
        )
          throw new PlatformError(
            'RESET_PREVIEW_CHANGED',
            '会话、任务或上传数量已变化，请刷新重置范围后重新确认',
            409,
          );
        const next = structuredClone(this.defaults);
        next.workers.revision = current.workers.revision + 1;
        next.skills.revision = current.skills.revision + 1;
        next.mcp.revision = current.mcp.revision + 1;
        next.mcp.secrets = {};
        for (const entry of next.mcp.entries) entry.configurationRevision = next.mcp.revision;
        const skills = this.skills.prepareReplacement(next.skills);
        const mcp = await this.mcp.prepareReplacement(
          next.mcp,
          next.workers.entries.map((worker) => worker.id),
        );
        let committed = false;
        let backup: Awaited<ReturnType<FactoryResetBackup['prepare']>> | undefined;
        try {
          const publish = this.platform.prepareConfiguration(
            {
              ...this.catalog,
              workers: next.workers.entries,
              skills: [],
              policies: this.catalog.policies.map((policy) => ({
                ...policy,
                allowedToolIds: policy.allowedToolIds.filter((id) => !id.startsWith('mcp_')),
              })),
            },
            skills.entries,
            mcp.entries,
          );
          backup = await this.backup.prepare(input.mode);
          await this.settings.commit(next, {
            factoryResetId: backup.id,
            expectedStatistics: input.expectedStatistics,
          });
          committed = true;
          publish();
          skills.publish();
          mcp.publish();
          await mcp.closePrevious();
          await backup.complete();
          return input.mode === 'backup'
            ? { mode: 'backup', backupId: backup.id }
            : { mode: 'direct', backupId: null };
        } catch (error) {
          if (committed)
            throw new PlatformError(
              'RESET_RECOVERY_REQUIRED',
              `恢复已提交，请重启服务完成文件整理。操作编号：${backup!.id}`,
              503,
            );
          await mcp.discard();
          if (backup) {
            try {
              await backup.rollback();
            } catch {
              throw new PlatformError(
                'RESET_RECOVERY_REQUIRED',
                `恢复未提交，请重启服务恢复原文件。操作编号：${backup.id}`,
                503,
              );
            }
          }
          throw error;
        }
      });
    });
  }
  async close() {
    this.stopped = true;
    await this.settings.run(async () => {});
  }
}
