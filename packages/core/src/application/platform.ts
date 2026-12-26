import {
  createTaskSchema,
  isTerminal,
  sessionDeleteSchema,
  sessionUpdateSchema,
  type SessionDelete,
  type SessionUpdate,
  type CreateTask,
  type WorkerDto,
} from '@digital-worker/contracts';
import {
  PlatformError,
  modelDisplayName,
  policyAllowsTool,
  skillReadToolIds,
  Registry,
  type Catalog,
  type ToolDefinition,
  type ExecutionSnapshot,
  type Skill,
  type Worker,
} from '../domain/index.js';
import type {
  AgentRuntime,
  CredentialResolver,
  FileStore,
  Logger,
  PlatformStore,
} from '../ports/index.js';
import { buildPlan } from './context/builder.js';
import { authorizedTools } from './tools/invoker.js';

export interface PlatformDependencies {
  catalog: Catalog;
  tools: ToolDefinition[];
  store: PlatformStore;
  files: FileStore;
  runtime: AgentRuntime;
  credentials: CredentialResolver;
  logger: Logger;
  limits: { maxTurns: number; timeoutMs: number; maxUploadBytes: number };
  executionModelId?: string;
}
export class AgentPlatform {
  private toolHistory = new Map<string, ToolDefinition>();
  private workers;
  private models;
  private skills;
  private policies;
  private tools;
  private active: { runId: string; controller: AbortController; cancelled: boolean } | null = null;
  private dispatching: Promise<void> | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private stopped = true;
  private maintenance = false;
  private inputOperations = 0;
  constructor(private deps: PlatformDependencies) {
    this.workers = new Registry(deps.catalog.workers);
    this.models = new Registry(deps.catalog.models);
    this.skills = new Registry(deps.catalog.skills);
    this.policies = new Registry(deps.catalog.policies);
    this.tools = new Registry(deps.tools);
    this.rememberTools(deps.tools);
    for (const policy of this.policies.all()) {
      for (const id of policy.allowedToolIds) this.tools.get(id);
    }
    for (const w of this.workers.all()) {
      if (!deps.catalog.archivedModels?.some((model) => model.id === w.modelId))
        this.models.get(w.modelId);
      this.policies.get(w.permissionPolicyId);
      for (const id of w.skillIds) this.skills.get(id);
      for (const id of w.toolIds) this.tools.get(id);
      for (const id of w.toolIds) {
        const source = this.tools.get(id).source;
        if (source && !w.mcpServerIds.includes(source.serverId))
          throw new PlatformError('MCP_NOT_BOUND', 'MCP 工具需要绑定对应的服务');
      }
    }
  }
  private rememberTools(tools: ToolDefinition[]) {
    for (const tool of tools)
      if (tool.source) this.toolHistory.set(tool.id + '@' + tool.source.version, tool);
  }
  isMaintaining() {
    return this.maintenance;
  }
  async withMaintenance<T>(action: () => Promise<T>): Promise<T> {
    if (this.stopped || this.maintenance || this.active || this.dispatching || this.inputOperations)
      throw new PlatformError(
        'RESET_BUSY',
        '有任务或上传正在处理，请结束后再执行数据恢复或重置',
        409,
      );
    this.maintenance = true;
    let requiresRecovery = false;
    try {
      if (this.active || (await this.deps.store.resetStatistics()).pendingRuns)
        throw new PlatformError(
          'RESET_BUSY',
          '有活动或排队任务，请结束后再执行数据恢复或重置',
          409,
        );
      return await action();
    } catch (error) {
      requiresRecovery = error instanceof PlatformError && error.code === 'RESET_RECOVERY_REQUIRED';
      throw error;
    } finally {
      if (!requiresRecovery) {
        this.maintenance = false;
        this.wake();
      }
    }
  }
  prepareConfiguration(
    catalog: Catalog,
    skills: Array<{ skill: Skill; workerIds: string[] }>,
    mcp: Array<{ serverId: string; workerIds: string[]; tools: ToolDefinition[] }>,
  ) {
    const policies = new Registry(catalog.policies);
    for (const worker of catalog.workers) {
      if (
        !policies.has(worker.permissionPolicyId) ||
        worker.toolIds.some(
          (id) =>
            !id.startsWith('mcp_') &&
            !policyAllowsTool(policies.get(worker.permissionPolicyId), id),
        )
      )
        throw new PlatformError(
          'POLICY_WORKSPACE_INCOMPATIBLE',
          `数字人「${worker.name}」的工具权限与本机权限策略不兼容`,
          409,
        );
    }
    const candidate = new AgentPlatform({
      ...this.deps,
      catalog,
      tools: this.deps.tools.filter((tool) => !tool.source),
    });
    candidate.applySkills(skills);
    candidate.applyMcp(mcp);
    return () => {
      this.workers = candidate.workers;
      this.models = candidate.models;
      this.skills = candidate.skills;
      this.policies = candidate.policies;
      this.tools = candidate.tools;
      this.toolHistory = candidate.toolHistory;
      this.deps.catalog = candidate.deps.catalog;
    };
  }
  validateSkills(
    entries: Array<{ skill: Skill; workerIds: string[] }>,
    candidates = this.workers.all(),
  ) {
    const workers = new Registry(candidates);
    new Registry(entries.map((entry) => entry.skill));
    for (const entry of entries)
      for (const id of entry.workerIds) {
        if (!workers.has(id))
          throw new PlatformError('SKILL_WORKER_NOT_FOUND', '绑定的数字人不存在');
        const worker = workers.get(id);
        const policy = this.policies.get(worker.permissionPolicyId);
        const required = skillReadToolIds(Object.keys(entry.skill.resources).length > 0);
        if (
          required.some((tool) => !worker.toolIds.includes(tool) || !policyAllowsTool(policy, tool))
        )
          throw new PlatformError(
            'SKILL_TOOLS_NOT_AUTHORIZED',
            '数字人尚未获得技能读取工具的授权',
            403,
          );
      }
  }
  workerOptions() {
    return {
      models: this.models.all().map((model) => ({
        id: model.id,
        name: modelDisplayName(model.name, model.model),
        model: model.model,
        displayName: model.name,
        providerId: null,
        providerName: null,
        unavailableReason: !model.enabled
          ? ('model_disabled' as const)
          : model.provider !== 'demo' && !this.deps.credentials.available(model.apiKeyRef)
            ? ('credentials_missing' as const)
            : null,
        enabled: model.enabled,
        ready:
          model.enabled &&
          (model.provider === 'demo' || this.deps.credentials.available(model.apiKeyRef)),
        mode: model.provider === 'demo' ? ('demo' as const) : ('live' as const),
      })),
      policies: this.policies.all().map((policy) => ({
        id: policy.id,
        name: policy.name ?? policy.id,
        toolIds: policy.allowedToolIds.filter(
          (id) => !id.startsWith('mcp_') && policyAllowsTool(policy, id),
        ),
        readTaskFile: policy.readTaskFile,
        readSkillResources: policy.readSkillResources,
      })),
    };
  }
  prepareModels(models: Catalog['models'], archivedModels: NonNullable<Catalog['archivedModels']>) {
    const registry = new Registry(models);
    for (const worker of this.workers.all())
      if (
        !registry.has(worker.modelId) &&
        !archivedModels.some((model) => model.id === worker.modelId)
      )
        throw new PlatformError('MODEL_IN_USE', '数字人引用的模型不能移除', 409);
    return () => {
      this.models = registry;
      this.deps.catalog = { ...this.deps.catalog, models, archivedModels };
    };
  }
  validateWorker(worker: Worker) {
    this.assertModelAvailable(worker.modelId);
    this.models.get(worker.modelId);
    const policy = this.policies.get(worker.permissionPolicyId);
    for (const id of worker.toolIds) {
      const tool = this.tools.get(id);
      if (tool.source || !policyAllowsTool(policy, id))
        throw new PlatformError('WORKER_TOOLS_NOT_AUTHORIZED', '数字人工具超出授权范围', 403);
    }
  }
  validateWorkerSkills(worker: Worker, entries: Array<{ skill: Skill; workerIds: string[] }>) {
    this.validateSkills(entries, [
      ...this.workers.all().filter((item) => item.id !== worker.id),
      worker,
    ]);
  }
  applyWorker(worker: Worker) {
    // Bindings are subsequently applied by the two management services in this same turn.
    const exists = this.workers.has(worker.id);
    const workers = exists
      ? this.workers.all().map((item) => (item.id === worker.id ? worker : item))
      : [...this.workers.all(), worker];
    this.workers = new Registry(workers);
    this.deps.catalog = { ...this.deps.catalog, workers };
  }
  applySkills(entries: Array<{ skill: Skill; workerIds: string[] }>) {
    this.validateSkills(entries);
    const skills = entries.map((entry) => entry.skill);
    const workers = this.workers.all().map((worker) => ({
      ...worker,
      skillIds: entries
        .filter((entry) => entry.workerIds.includes(worker.id))
        .map((entry) => entry.skill.id),
    }));
    this.skills = new Registry(skills);
    this.workers = new Registry(workers);
    this.deps.catalog = { ...this.deps.catalog, skills, workers };
  }
  applyMcp(entries: Array<{ serverId: string; workerIds: string[]; tools: ToolDefinition[] }>) {
    const mcpTools = entries.flatMap((entry) => entry.tools);
    const workers = this.deps.catalog.workers.map((worker) => {
      const bound = entries.filter((entry) => entry.workerIds.includes(worker.id));
      return {
        ...worker,
        mcpServerIds: bound.map((entry) => entry.serverId),
        toolIds: [
          ...worker.toolIds.filter((id) => !id.startsWith('mcp_')),
          ...bound.flatMap((entry) => entry.tools.map((tool) => tool.id)),
        ],
      };
    });
    const policies = this.withMcpToolIds(this.deps.catalog.policies, workers);
    const tools = [...this.deps.tools.filter((tool) => !tool.source), ...mcpTools];
    const workerRegistry = new Registry(workers);
    const policyRegistry = new Registry(policies);
    const toolRegistry = new Registry(tools);
    this.rememberTools(mcpTools);
    this.workers = workerRegistry;
    this.policies = policyRegistry;
    this.tools = toolRegistry;
    this.deps.catalog = { ...this.deps.catalog, workers, policies };
  }
  private withMcpToolIds(policies: Catalog['policies'], workers: Worker[]) {
    return policies.map((policy) => ({
      ...policy,
      allowedToolIds: [
        ...new Set([
          ...policy.allowedToolIds.filter((id) => !id.startsWith('mcp_')),
          ...workers
            .filter((worker) => worker.permissionPolicyId === policy.id)
            .flatMap((worker) => worker.toolIds.filter((id) => id.startsWith('mcp_'))),
        ]),
      ],
    }));
  }
  preparePolicies(entries: Catalog['policies']) {
    for (const entry of entries)
      for (const id of entry.allowedToolIds)
        if (this.tools.get(id).source)
          throw new PlatformError('POLICY_TOOL_UNSUPPORTED', '策略只管理内置工具');
    const policies = this.withMcpToolIds(entries, this.workers.all());
    const registry = new Registry(policies);
    return () => {
      this.policies = registry;
      this.deps.catalog = { ...this.deps.catalog, policies };
    };
  }
  async start() {
    await this.deps.store.importCatalog(this.deps.catalog);
    await this.deps.store.recoverInterrupted();
    this.stopped = false;
    this.tick = setInterval(() => this.wake(), 250);
    this.tick.unref();
    this.wake();
  }
  private assertModelAvailable(id: string) {
    if (this.deps.catalog.archivedModels?.some((model) => model.id === id))
      throw new PlatformError('MODEL_REMOVED', '数字人绑定的模型已取消接入，请重新选择模型', 409);
  }
  listWorkers(): WorkerDto[] {
    return this.workers.all().map((w) => {
      const archived = this.deps.catalog.archivedModels?.find((model) => model.id === w.modelId);
      const model = archived ? null : this.models.get(this.deps.executionModelId ?? w.modelId);
      const displayModel = model ?? archived!;
      const ready =
        w.status === 'active' &&
        Boolean(
          model?.enabled &&
            (model.provider === 'demo' || this.deps.credentials.available(model.apiKeyRef)),
        );
      return {
        id: w.id,
        name: w.name,
        role: w.role,
        status: w.status,
        description: w.description,
        skills: w.skillIds.map((id) => {
          const s = this.skills.get(id);
          return { id: s.id, name: s.name, description: s.description };
        }),
        tools: w.toolIds,
        modelName: modelDisplayName(displayModel.name, displayModel.model),
        mode: model?.provider === 'demo' ? 'demo' : 'live',
        ready,
        unavailableReason: ready
          ? null
          : w.status === 'disabled'
            ? '该数字人已停用，仍可查看历史会话'
            : archived
              ? '该数字人绑定的模型已取消接入，请重新选择模型'
              : !model?.enabled
                ? '该数字人绑定的模型已停用'
                : '请在模型管理中配置凭证，或设置对应的服务端环境变量',
      };
    });
  }
  async worker(id: string): Promise<WorkerDto> {
    const current = this.listWorkers().find((worker) => worker.id === id);
    if (current) return current;
    const archived = await this.deps.store.archivedWorker(id);
    if (!archived) throw new PlatformError('WORKER_NOT_FOUND', '数字人不存在', 404);
    return {
      ...archived,
      status: 'disabled',
      skills: [],
      tools: [],
      ready: false,
      archived: true,
      unavailableReason: '该数字人已删除，仅可查看历史会话。',
    };
  }
  workerDeletionStats(id: string) {
    return this.deps.store.workerDeletionStats(id);
  }
  removeWorker(id: string) {
    const workers = this.workers.all().filter((worker) => worker.id !== id);
    this.workers = new Registry(workers);
    this.deps.catalog = { ...this.deps.catalog, workers };
  }
  private async withInput<T>(operation: () => Promise<T>) {
    if (this.maintenance)
      throw new PlatformError('PLATFORM_MAINTENANCE', '正在恢复或重置数据，请稍后重试', 503);
    this.inputOperations++;
    try {
      return await operation();
    } finally {
      this.inputOperations--;
    }
  }
  upload(name: string, data: Uint8Array) {
    return this.withInput(() => this.saveUpload(name, data));
  }
  private async saveUpload(name: string, data: Uint8Array) {
    if (!/\.(md|txt)$/i.test(name))
      throw new PlatformError('UNSUPPORTED_FILE', '仅支持 Markdown 和纯文本文件');
    if (data.byteLength === 0 || data.byteLength > this.deps.limits.maxUploadBytes)
      throw new PlatformError('UPLOAD_SIZE', '文件必须为非空且不超过 2 MiB', 413);
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      throw new PlatformError('INVALID_ENCODING', '请上传 UTF-8 编码的文本');
    }
    if (data.includes(0)) throw new PlatformError('INVALID_TEXT', '文件包含二进制内容');
    const safeName = name
      .split(/[\\/]/)
      .at(-1)!
      .replace(/[\x00-\x1f\x7f]/g, '')
      .slice(0, 180);
    const file = await this.deps.files.save(data);
    const upload = {
      ...file,
      id: crypto.randomUUID(),
      name: safeName,
      size: data.byteLength,
      createdAt: new Date().toISOString(),
      taskId: null,
    };
    try {
      await this.deps.store.saveUpload(upload);
    } catch (error) {
      await this.deps.files.remove(file.storageKey);
      throw error;
    }
    return { id: upload.id, name: upload.name, size: upload.size, createdAt: upload.createdAt };
  }
  createTask(input: CreateTask, requestKey: string) {
    return this.withInput(() => this.submitTask(input, requestKey));
  }
  retryTask(id: string, requestKey: string) {
    return this.withInput(async () => {
      const original = await this.task(id);
      if (original.run.status !== 'failed')
        throw new PlatformError('TASK_NOT_FAILED', '只能重试执行失败的任务', 409);
      return this.submitTask(
        {
          workerId: original.workerId,
          sessionId: original.sessionId,
          input: original.input,
          uploadId: original.upload?.id,
        },
        requestKey,
        id,
      );
    });
  }
  private async submitTask(input: CreateTask, requestKey: string, retryOf?: string) {
    input = createTaskSchema.parse(input);
    if (!/^[a-zA-Z0-9_-]{8,100}$/.test(requestKey))
      throw new PlatformError('INVALID_IDEMPOTENCY_KEY', '需要有效的 Idempotency-Key');
    if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
    const requestDigest = JSON.stringify(retryOf ? { retryOf, input } : input);
    const previous = await this.deps.store.findByRequestKey(requestKey);
    if (previous) {
      if (previous.requestDigest !== requestDigest)
        throw new PlatformError('IDEMPOTENCY_CONFLICT', '此提交标识已用于其他内容', 409);
      return previous;
    }
    if (!this.workers.has(input.workerId) && (await this.deps.store.archivedWorker(input.workerId)))
      throw new PlatformError('WORKER_DELETED', '数字人已删除，不能创建新任务', 409);
    const worker = this.workers.get(input.workerId);
    this.assertModelAvailable(worker.modelId);
    const model = this.models.get(this.deps.executionModelId ?? worker.modelId);
    if (worker.status !== 'active' || !model.enabled)
      throw new PlatformError('WORKER_DISABLED', '数字人或模型已停用', 409);
    if (model.provider !== 'demo' && !this.deps.credentials.available(model.apiKeyRef))
      throw new PlatformError(
        'MODEL_NOT_CONFIGURED',
        '请先在模型管理中配置凭证或对应的服务端环境变量',
        409,
      );
    const policy = this.policies.get(worker.permissionPolicyId);
    const snapshot: ExecutionSnapshot = {
      worker,
      model,
      policy,
      skills: worker.skillIds.map((id) => this.skills.get(id)),
      toolVersions: Object.fromEntries(
        worker.toolIds.flatMap((id) => {
          const source = this.tools.get(id).source;
          return source ? [[id, source.version]] : [];
        }),
      ),
    };
    const task = await this.deps.store.createTask({
      id: crypto.randomUUID(),
      sessionId: input.sessionId ?? crypto.randomUUID(),
      runId: crypto.randomUUID(),
      input,
      inheritUpload: !retryOf,
      requestKey,
      requestDigest,
      snapshot,
    });
    this.wake();
    return task;
  }
  async task(id: string) {
    const t = await this.deps.store.getTask(id);
    if (!t) throw new PlatformError('NOT_FOUND', '任务不存在', 404);
    return t;
  }
  async run(id: string) {
    const r = await this.deps.store.getRun(id);
    if (!r) throw new PlatformError('NOT_FOUND', '运行不存在', 404);
    return r;
  }
  async session(id: string) {
    const session = await this.deps.store.getSession(id);
    if (!session) throw new PlatformError('NOT_FOUND', '会话不存在', 404);
    return session;
  }
  updateSession(id: string, change: SessionUpdate) {
    return this.withInput(() => {
      const { workerId, expectedRevision, ...fields } = sessionUpdateSchema.parse(change);
      return this.changeSession(id, { workerId, expectedRevision }, fields);
    });
  }
  deleteSession(id: string, request: SessionDelete) {
    return this.withInput(() =>
      this.changeSession(id, sessionDeleteSchema.parse(request), {
        deletedAt: new Date().toISOString(),
        pinned: false,
      }),
    );
  }
  private async changeSession(
    id: string,
    { workerId, expectedRevision }: SessionDelete,
    fields: Parameters<PlatformStore['updateSession']>[3],
  ) {
    if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
    const session = await this.session(id);
    if (workerId !== session.workerId)
      throw new PlatformError('SESSION_NOT_AUTHORIZED', '会话不属于当前数字人', 403);
    if (!this.workers.has(workerId))
      throw new PlatformError('WORKER_DELETED', '已删除数字人的会话仅供查看', 409);
    if (session.deleted)
      throw new PlatformError('SESSION_DELETED', '会话已删除，仅可查看历史', 409);
    if (session.revision !== expectedRevision)
      throw new PlatformError('SESSION_CONFLICT', '会话已变化，请刷新后重试', 409);
    if (fields.deletedAt && !isTerminal(session.lastStatus))
      throw new PlatformError('SESSION_BUSY', '会话有活动或排队任务，请先停止或等待完成', 409);
    return this.deps.store.updateSession(id, workerId, expectedRevision, fields);
  }
  async cancel(id: string) {
    const run = await this.run(id);
    if (isTerminal(run.status)) return run;
    if (this.active?.runId === id) {
      this.active.cancelled = true;
      this.active.controller.abort();
    } else await this.deps.store.finish(id, 'cancelled', {});
    return this.run(id);
  }
  wake() {
    if (this.stopped || this.maintenance || this.dispatching) return;
    this.dispatching = this.dispatch()
      .catch(() => this.deps.logger.error({ code: 'DISPATCH_FAILED' }, '运行派发失败'))
      .finally(() => {
        this.dispatching = null;
      });
  }
  private async dispatch() {
    while (!this.stopped && !this.maintenance) {
      const run = await this.deps.store.claimNext();
      if (!run) return;
      const task = await this.task(run.taskId);
      if (isTerminal((await this.run(run.id)).status)) continue;
      const controller = new AbortController();
      const state = { runId: run.id, controller, cancelled: false };
      this.active = state;
      const timeoutSignal = AbortSignal.timeout(this.deps.limits.timeoutMs);
      const signal = AbortSignal.any([controller.signal, timeoutSignal]);
      try {
        await this.deps.files.ensureWorkspace(task.workerId, task.id);
        const history = await this.deps.store.sessionHistory(task.sessionId, task.id);
        const plan = buildPlan(run, task, this.deps.limits, history);
        const definitions = run.snapshot.worker.toolIds
          .map((id) => {
            const version = run.snapshot.toolVersions?.[id];
            return (version && this.toolHistory.get(id + '@' + version)) || this.tools.get(id);
          })
          .filter(
            (t) =>
              t.enabled &&
              policyAllowsTool(run.snapshot.policy, t.id) &&
              (t.id !== 'read_file' || task.upload),
          );
        const tools = authorizedTools(
          definitions,
          {
            taskId: task.id,
            runId: run.id,
            workerId: task.workerId,
            fileId: task.upload?.id ?? null,
            snapshot: run.snapshot,
            signal,
          },
          this.deps.store,
        );
        await this.deps.store.appendEvent(run.id, {
          type: 'run.started',
          payload: {
            workerName: run.snapshot.worker.name,
            modelName: modelDisplayName(run.snapshot.model.name, run.snapshot.model.model),
            mode: run.snapshot.model.provider === 'demo' ? 'demo' : 'live',
          },
        });
        const result = await this.deps.runtime.execute(
          plan,
          tools,
          async (event) => {
            signal.throwIfAborted();
            await this.deps.store.appendEvent(run.id, event);
          },
          signal,
        );
        signal.throwIfAborted();
        await this.deps.store.finish(run.id, 'succeeded', result);
      } catch (error) {
        if (state.cancelled) await this.deps.store.finish(run.id, 'cancelled', {});
        else {
          const safe = timeoutSignal.aborted
            ? new PlatformError('RUN_TIMEOUT', '执行超时，请缩小任务后重试')
            : this.stopped
              ? new PlatformError('PROCESS_INTERRUPTED', '服务关闭导致执行中断')
              : error instanceof PlatformError
                ? error
                : new PlatformError('RUN_FAILED', '执行失败，请检查模型配置后重试');
          await this.deps.store.finish(run.id, 'failed', {
            error: { code: safe.code, message: safe.message },
          });
          this.deps.logger.error({ runId: run.id, code: safe.code }, '任务执行失败');
        }
      } finally {
        this.active = null;
      }
    }
  }
  async stop() {
    this.stopped = true;
    if (this.tick) clearInterval(this.tick);
    this.active?.controller.abort();
    await this.dispatching;
  }
}
