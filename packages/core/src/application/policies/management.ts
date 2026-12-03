import {
  permissionPolicyDeleteSchema,
  permissionPolicySchema,
  permissionPolicyWriteSchema,
  policyTools,
  type ManagedPermissionPolicy,
  type PermissionPolicyDelete,
  type PermissionPolicyDetailDto,
  type PermissionPolicyListDto,
  type PermissionPolicyWrite,
} from '@digital-worker/contracts';
import {
  PlatformError,
  policyAllowsTool,
  skillReadToolIds,
  type Catalog,
} from '../../domain/index.js';
import type { PermissionSettingsState, PermissionSettingsStore } from '../../ports/index.js';
import type { AgentPlatform } from '../platform.js';
import type { ManagementSettings } from '../settings.js';
import type { SkillManagement } from '../skills/management.js';

const builtInId = 'analyst-readonly';

export function initialPermissionPolicies(
  policies: Catalog['policies'],
): ManagedPermissionPolicy[] {
  return policies.map((policy) => {
    const allowedToolIds = policyTools
      .map(({ id }) => id)
      .filter((id) => policyAllowsTool(policy, id));
    return permissionPolicySchema.parse({
      id: policy.id,
      name: policy.name ?? (policy.id === builtInId ? '需求分析只读' : policy.id),
      allowedToolIds,
      readTaskFile: allowedToolIds.includes('read_file'),
      readSkillResources: allowedToolIds.includes('read_skill_resource'),
    });
  });
}

export class PermissionManagement {
  private stopped = false;

  constructor(
    private store: PermissionSettingsStore,
    private settings: ManagementSettings,
    private platform: AgentPlatform,
    private skills: SkillManagement,
    private state: PermissionSettingsState,
    private catalog: Catalog,
  ) {}

  list(): PermissionPolicyListDto {
    const workers = this.settings.snapshot().workers;
    return {
      revision: this.state.revision,
      workerRevision: workers.revision,
      items: this.state.entries.map((policy) => ({
        ...policy,
        builtIn: policy.id === builtInId,
        workers: workers.entries
          .filter((worker) => worker.permissionPolicyId === policy.id)
          .map(({ id, name, status }) => ({ id, name, status })),
      })),
    };
  }

  detail(id: string): PermissionPolicyDetailDto {
    const { revision, workerRevision, items } = this.list();
    const policy = items.find((item) => item.id === id);
    if (!policy) throw new PlatformError('POLICY_NOT_FOUND', '权限策略不存在', 404);
    return { ...policy, revision, workerRevision };
  }

  save(input: PermissionPolicyWrite, updateId?: string) {
    return this.settings.run(async () => {
      const { expectedRevision, ...policy } = permissionPolicyWriteSchema.parse(input);
      this.assertRevision(expectedRevision);
      const current = this.state.entries.find((entry) => entry.id === policy.id);
      if (updateId && (policy.id !== updateId || !current))
        throw new PlatformError('POLICY_ID_IMMUTABLE', '策略不存在或 ID 已改变', 409);
      if (current && !updateId) throw new PlatformError('POLICY_ID_EXISTS', '策略 ID 已存在', 409);
      if (current?.id === builtInId)
        throw new PlatformError('POLICY_BUILT_IN', '请复制内置策略后再编辑', 409);
      if (!current && (await this.store.isRetired(policy.id)))
        throw new PlatformError('POLICY_ID_RETIRED', '该 ID 已保留给历史配置，请使用新的 ID', 409);
      this.assertCompatibleBindings(policy);
      await this.commit(
        current
          ? this.state.entries.map((entry) => (entry.id === policy.id ? policy : entry))
          : [...this.state.entries, policy],
      );
      return this.detail(policy.id);
    });
  }

  remove(id: string, input: PermissionPolicyDelete) {
    return this.settings.run(async () => {
      const { expectedRevision, expectedWorkerRevision } =
        permissionPolicyDeleteSchema.parse(input);
      this.assertRevision(expectedRevision);
      if (expectedWorkerRevision !== this.settings.workerRevision())
        throw new PlatformError('POLICY_REVISION_CONFLICT', '数字人绑定已变化，请刷新范围', 409);
      const policy = this.detail(id);
      if (policy.builtIn)
        throw new PlatformError('POLICY_BUILT_IN', '内置策略保留供安装预设使用', 409);
      if (policy.workers.length)
        throw new PlatformError('POLICY_IN_USE', '请先为关联数字人更换策略', 409);
      await this.commit(
        this.state.entries.filter((entry) => entry.id !== id),
        id,
      );
      return this.list();
    });
  }

  private assertRevision(expectedRevision: number) {
    if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
    if (expectedRevision !== this.state.revision)
      throw new PlatformError(
        'POLICY_REVISION_CONFLICT',
        '权限策略已变化，请重新加载后再操作',
        409,
      );
  }

  private assertCompatibleBindings(policy: ManagedPermissionPolicy) {
    const skills = this.skills.list().items;
    const workers = this.settings
      .snapshot()
      .workers.entries.filter((worker) => worker.permissionPolicyId === policy.id);
    const impacts = workers.flatMap((worker) => {
      const tools = worker.toolIds.filter(
        (id) => !id.startsWith('mcp_') && !policyAllowsTool(policy, id),
      );
      const blockedSkills = skills.filter(
        (skill) =>
          skill.workerIds.includes(worker.id) &&
          skillReadToolIds(skill.resourcePaths.length > 0).some(
            (id) => !policyAllowsTool(policy, id),
          ),
      );
      if (!tools.length && !blockedSkills.length) return [];
      const names = [
        ...tools.map((id) => policyTools.find((tool) => tool.id === id)?.label ?? id),
        ...blockedSkills.map((skill) => '技能「' + skill.name + '」'),
      ];
      return [`「${worker.name}」(${names.join('、')})`];
    });
    if (impacts.length)
      throw new PlatformError(
        'POLICY_BINDING_CONFLICT',
        '请先调整这些数字人的策略或技能绑定：' + impacts.join('、'),
        409,
      );
  }

  private async commit(entries: ManagedPermissionPolicy[], removedId?: string) {
    const next = { revision: this.state.revision + 1, entries };
    const publish = this.platform.preparePolicies(entries);
    await this.store.save(next, this.state.revision, this.settings.workerRevision(), removedId);
    this.state = next;
    this.settings.publishWorkerRevision();
    this.catalog.policies = entries;
    publish();
  }

  async close() {
    this.stopped = true;
    await this.settings.run(async () => {});
  }
}
