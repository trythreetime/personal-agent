import {
  skillWriteSchema,
  type SkillListDto,
  type SkillDetailDto,
  type SkillWrite,
  type SkillDeletionPreview,
  deleteRequestSchema,
} from '@digital-worker/contracts';
import { PlatformError, type Skill, type Worker } from '../../domain/index.js';
import type {
  ManagedSkillEntry,
  SkillCompiler,
  SkillSettingsState,
  SkillSettingsStore,
  ManagementQueue,
} from '../../ports/index.js';
import type { AgentPlatform } from '../platform.js';

export class SkillManagement {
  private state: SkillSettingsState = { revision: 0, entries: [] };
  private compiled: Skill[] = [];
  private tail = Promise.resolve();
  private stopped = false;
  constructor(
    private store: SkillSettingsStore,
    private compiler: SkillCompiler,
    private platform: AgentPlatform,
    private queue?: ManagementQueue,
  ) {}
  async initialize(seed: ManagedSkillEntry[]) {
    const next = (await this.store.load()) ?? { revision: 0, entries: seed };
    const compiled = next.entries.map((entry) => this.compiler.compile(entry));
    this.platform.validateSkills(
      compiled.map((skill, i) => ({ skill, workerIds: next.entries[i]!.workerIds })),
    );
    await this.store.save(next);
    this.state = next;
    this.compiled = compiled;
    this.apply();
  }
  private apply() {
    this.platform.applySkills(
      this.compiled.map((skill, i) => ({ skill, workerIds: this.state.entries[i]!.workerIds })),
    );
  }
  applyState(state: SkillSettingsState) {
    this.state = state;
    this.apply();
  }
  prepareReplacement(state: SkillSettingsState) {
    const compiled = state.entries.map((entry) => this.compiler.compile(entry));
    return {
      entries: compiled.map((skill, i) => ({ skill, workerIds: state.entries[i]!.workerIds })),
      publish: () => {
        this.state = state;
        this.compiled = compiled;
      },
    };
  }
  validateWorkerBindings(worker: Worker, state: SkillSettingsState) {
    this.platform.validateWorkerSkills(
      worker,
      this.compiled.map((skill, i) => ({ skill, workerIds: state.entries[i]!.workerIds })),
    );
  }
  list(): SkillListDto {
    return {
      revision: this.state.revision,
      items: this.compiled.map((skill, i) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        version: skill.version,
        workerIds: [...this.state.entries[i]!.workerIds],
        resourcePaths: Object.keys(skill.resources),
      })),
    };
  }
  detail(id: string): SkillDetailDto {
    const index = this.compiled.findIndex((skill) => skill.id === id);
    if (index === -1) throw new PlatformError('SKILL_NOT_FOUND', '技能不存在', 404);
    return structuredClone({
      ...this.list().items[index]!,
      ...this.state.entries[index]!,
      revision: this.state.revision,
    });
  }
  deletionPreview(id: string): SkillDeletionPreview {
    const skill = this.detail(id);
    const workers = this.platform.listWorkers();
    return {
      id: skill.id,
      name: skill.name,
      revision: skill.revision,
      workers: skill.workerIds.map((id) => ({
        id,
        name: workers.find((worker) => worker.id === id)?.name ?? id,
      })),
      resourceCount: skill.resourcePaths.length,
    };
  }
  remove(id: string, expectedRevision: number) {
    const action = async () => {
      if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
      deleteRequestSchema.parse({ expectedRevision });
      if (this.state.revision !== expectedRevision)
        throw new PlatformError(
          'SKILL_REVISION_CONFLICT',
          '技能或绑定已变化，请刷新后重新确认删除',
          409,
        );
      const index = this.compiled.findIndex((skill) => skill.id === id);
      if (index === -1) throw new PlatformError('SKILL_NOT_FOUND', '技能不存在', 404);
      const next = {
        revision: this.state.revision + 1,
        entries: this.state.entries.filter((_, i) => i !== index),
      };
      const compiled = this.compiled.filter((_, i) => i !== index);
      await this.store.save(next);
      this.state = next;
      this.compiled = compiled;
      this.apply();
      return this.list();
    };
    const pending = this.queue ? this.queue.run(action) : this.tail.then(action);
    this.tail = pending.then(
      () => {},
      () => {},
    );
    return pending;
  }
  save(input: SkillWrite, updateId?: string) {
    const action = async () => {
      if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
      input = skillWriteSchema.parse(input);
      if (input.expectedRevision !== this.state.revision)
        throw new PlatformError(
          'SKILL_REVISION_CONFLICT',
          '技能已被其他页面更新，请刷新后再保存',
          409,
        );
      const entry: ManagedSkillEntry = {
        document: input.document,
        resources: structuredClone(input.resources),
        workerIds: [...new Set(input.workerIds)],
      };
      const skill = this.compiler.compile(entry);
      const index = this.compiled.findIndex((old) => old.id === skill.id);
      if (updateId && (updateId !== skill.id || index === -1))
        throw new PlatformError(
          'SKILL_ID_IMMUTABLE',
          '技能不存在或 SKILL.md 中的 name 被修改',
          409,
        );
      if (!updateId && index !== -1)
        throw new PlatformError('SKILL_ID_EXISTS', '技能 ID 已存在', 409);
      if (!updateId && (await this.store.isRetired(skill.id)))
        throw new PlatformError('SKILL_ID_RETIRED', '该技能 ID 已删除，请使用新的 ID', 409);
      const compiled =
        index === -1
          ? [...this.compiled, skill]
          : this.compiled.map((old, i) => (i === index ? skill : old));
      const next = {
        revision: this.state.revision + 1,
        entries:
          index === -1
            ? [...this.state.entries, entry]
            : this.state.entries.map((old, i) => (i === index ? entry : old)),
      };
      this.platform.validateSkills(
        compiled.map((value, i) => ({ skill: value, workerIds: next.entries[i]!.workerIds })),
      );
      await this.store.save(next);
      this.state = next;
      this.compiled = compiled;
      this.apply();
      return this.list();
    };
    const pending = this.queue ? this.queue.run(action) : this.tail.then(action);
    this.tail = pending.then(
      () => {},
      () => {},
    );
    return pending;
  }
  async close() {
    this.stopped = true;
    await this.tail;
  }
}
