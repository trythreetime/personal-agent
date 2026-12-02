import {
  workerWriteSchema,
  type WorkerWrite,
  type WorkerConfigDto,
  type WorkerListDto,
  type WorkerOptionsDto,
  type WorkerDeletionPreview,
  deleteRequestSchema,
} from '@digital-worker/contracts';
import { PlatformError, type Worker } from '../../domain/index.js';
import type { AgentPlatform } from '../platform.js';
import type { ManagementSettings } from '../settings.js';
import type { McpManagement } from '../mcp/management.js';
import type { SkillManagement } from '../skills/management.js';

export class WorkerManagement {
  private stopped = false;
  constructor(
    private settings: ManagementSettings,
    private platform: AgentPlatform,
    private skills: SkillManagement,
    private mcp: McpManagement,
    private modelChoices: () => WorkerOptionsDto['models'],
  ) {}
  list(): WorkerListDto {
    return {
      revision: this.settings.workerRevision(),
      items: this.platform.listWorkers(),
    };
  }
  options(): WorkerOptionsDto {
    return {
      revision: this.list().revision,
      ...this.platform.workerOptions(),
      models: this.modelChoices(),
      skills: this.skills
        .list()
        .items.map(({ id, name, description }) => ({ id, name, description })),
      mcpServers: this.mcp.list().items.map((entry) => ({
        id: entry.config.id,
        name: entry.name,
        state: entry.state,
        toolNames: [...entry.config.allowedTools],
      })),
    };
  }
  detail(id: string): WorkerConfigDto {
    const state = this.settings.snapshot();
    const worker = state.workers.entries.find((entry) => entry.id === id);
    if (!worker) throw new PlatformError('WORKER_NOT_FOUND', '数字人不存在', 404);
    const { toolIds: _, skillIds: __, mcpServerIds: ___, ...base } = worker;
    return {
      ...base,
      revision: state.workers.revision,
      skillIds: this.skills
        .list()
        .items.filter((entry) => entry.workerIds.includes(id))
        .map((entry) => entry.id),
      mcpServerIds: state.mcp.entries
        .filter((entry) => entry.workerIds.includes(id))
        .map((entry) => entry.config.id),
    };
  }
  async deletionPreview(id: string): Promise<WorkerDeletionPreview> {
    const worker = this.detail(id);
    return {
      id: worker.id,
      name: worker.name,
      revision: worker.revision,
      ...(await this.platform.workerDeletionStats(id)),
      skillBindings: worker.skillIds.length,
      mcpBindings: worker.mcpServerIds.length,
    };
  }
  remove(id: string, expectedRevision: number) {
    return this.settings.run(async () => {
      if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
      deleteRequestSchema.parse({ expectedRevision });
      const next = this.settings.snapshot();
      if (next.workers.revision !== expectedRevision)
        throw new PlatformError(
          'WORKER_REVISION_CONFLICT',
          '配置或绑定已变化，请刷新后重新确认删除',
          409,
        );
      if (!next.workers.entries.some((worker) => worker.id === id))
        throw new PlatformError('WORKER_NOT_FOUND', '数字人不存在', 404);
      next.workers.entries = next.workers.entries.filter((worker) => worker.id !== id);
      next.workers.revision++;
      let skillChanged = false,
        mcpChanged = false;
      for (const entry of next.skills.entries)
        if (entry.workerIds.includes(id)) {
          entry.workerIds = entry.workerIds.filter((value) => value !== id);
          skillChanged = true;
        }
      for (const entry of next.mcp.entries)
        if (entry.workerIds.includes(id)) {
          entry.workerIds = entry.workerIds.filter((value) => value !== id);
          mcpChanged = true;
        }
      if (skillChanged) next.skills.revision++;
      if (mcpChanged) next.mcp.revision++;
      await this.settings.commit(next);
      this.platform.removeWorker(id);
      this.mcp.applyState(next.mcp);
      this.skills.applyState(next.skills);
      return this.list();
    });
  }
  save(input: WorkerWrite, updateId?: string) {
    return this.settings.run(async () => {
      if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
      input = workerWriteSchema.parse(input);
      const next = this.settings.snapshot();
      if (input.expectedRevision !== next.workers.revision)
        throw new PlatformError(
          'WORKER_REVISION_CONFLICT',
          '配置或绑定已被其他页面更新，请重新打开编辑后保存',
          409,
        );
      const index = next.workers.entries.findIndex((entry) => entry.id === input.id);
      if (updateId && (updateId !== input.id || index === -1))
        throw new PlatformError('WORKER_ID_IMMUTABLE', '数字人不存在或 ID 被修改', 409);
      if (!updateId && index !== -1)
        throw new PlatformError('WORKER_ID_EXISTS', '数字人 ID 已存在', 409);
      if (!updateId && (await this.settings.isIdRetired('worker', input.id)))
        throw new PlatformError(
          'WORKER_ID_RETIRED',
          '该数字人 ID 已删除并保留历史，请使用新的 ID',
          409,
        );
      const policy = this.platform
        .workerOptions()
        .policies.find((entry) => entry.id === input.permissionPolicyId);
      if (!policy) throw new PlatformError('WORKER_POLICY_NOT_FOUND', '授权策略不存在');
      const worker: Worker = {
        id: input.id,
        name: input.name,
        role: input.role,
        description: input.description,
        instructions: input.instructions,
        modelId: input.modelId,
        status: input.status,
        permissionPolicyId: input.permissionPolicyId,
        // Only existing policy-authorized built-in tools can be assigned here.
        toolIds: policy.toolIds,
        skillIds: [],
        mcpServerIds: [],
      };
      this.platform.validateWorker(worker);
      const selectedSkills = new Set(input.skillIds),
        selectedMcp = new Set(input.mcpServerIds);
      const knownSkills = this.skills.list().items;
      if ([...selectedSkills].some((id) => !knownSkills.some((entry) => entry.id === id)))
        throw new PlatformError('WORKER_SKILL_NOT_FOUND', '选择的技能不存在');
      if ([...selectedMcp].some((id) => !next.mcp.entries.some((entry) => entry.config.id === id)))
        throw new PlatformError('WORKER_MCP_NOT_FOUND', '选择的 MCP 服务不存在');
      const bind = (ids: string[], selected: boolean) => [
        ...ids.filter((id) => id !== worker.id),
        ...(selected ? [worker.id] : []),
      ];
      const previousSkills = JSON.stringify(next.skills.entries);
      const previousMcp = JSON.stringify(next.mcp.entries);
      next.skills.entries.forEach((entry, i) => {
        entry.workerIds = bind(entry.workerIds, selectedSkills.has(knownSkills[i]!.id));
      });
      next.mcp.entries.forEach((entry) => {
        entry.workerIds = bind(entry.workerIds, selectedMcp.has(entry.config.id));
      });
      if (previousSkills !== JSON.stringify(next.skills.entries)) next.skills.revision++;
      if (previousMcp !== JSON.stringify(next.mcp.entries)) next.mcp.revision++;
      this.skills.validateWorkerBindings(worker, next.skills);
      next.workers.revision++;
      if (index === -1) next.workers.entries.push(worker);
      else next.workers.entries[index] = worker;
      await this.settings.commit(next);
      this.platform.applyWorker(worker);
      this.mcp.applyState(next.mcp);
      this.skills.applyState(next.skills);
      return this.list();
    });
  }
  async close() {
    this.stopped = true;
    await this.settings.run(async () => {});
  }
}
