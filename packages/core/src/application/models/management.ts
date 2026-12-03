import { compileProviderModels, modelProviderConfigSchema } from '../../domain/model-providers.js';
import {
  modelProviderWriteSchema,
  providerModelWriteSchema,
  providerModelImportSchema,
  type ModelProviderWrite,
  type ModelProviderListDto,
  type ModelProviderDetailDto,
  type ProviderModelWrite,
  type ProviderModelImport,
  modelProbeSchema,
  modelDiscoverySchema,
  type ModelDiscovery,
  modelWriteSchema,
  type ModelProbe,
  type ModelWrite,
  type ModelListDto,
  type WorkerOptionsDto,
  type ModelDetailDto,
  modelDeletionRequestSchema,
  type ModelDeletionRequest,
  type ModelDeletionPreview,
} from '@digital-worker/contracts';
import {
  PlatformError,
  modelConfigSchema,
  type Catalog,
  type ModelConfig,
} from '../../domain/index.js';
import type {
  ModelSettingsState,
  ModelSettingsStore,
  ModelCredentials,
  ModelConnectionTester,
  ModelCatalogReader,
  ModelRemoval,
} from '../../ports/index.js';
import type { ManagementSettings } from '../settings.js';
import type { AgentPlatform } from '../platform.js';
export class ModelManagement {
  private stopped = false;
  private probes = new Set<AbortController>();
  private internal: ModelConfig[];
  constructor(
    private store: ModelSettingsStore,
    private settings: ManagementSettings,
    private platform: AgentPlatform,
    private credentials: ModelCredentials,
    private tester: ModelConnectionTester,
    private state: ModelSettingsState,
    private catalog: Catalog,
    private reader: ModelCatalogReader,
  ) {
    this.internal = catalog.models.filter((model) => model.provider === 'demo');
  }
  list(): ModelListDto {
    const workers = this.settings.snapshot().workers.entries;
    return {
      revision: this.state.revision,
      items: this.state.entries.map((model) => {
        const { apiKeyRef, ...config } = model;
        const managed = apiKeyRef.startsWith('env:MODEL_WEB_');
        return {
          ...config,
          provider: model.provider as 'openai' | 'openai-compatible',
          credentialMode: managed ? 'managed' : 'environment',
          ...(managed ? {} : { envKeyRef: apiKeyRef }),
          hasManagedKey: managed && Boolean(this.state.secrets[apiKeyRef]),
          ready: model.enabled && this.credentials.available(apiKeyRef),
          workerCount: workers.filter((worker) => worker.modelId === model.id).length,
        };
      }),
    };
  }
  detail(id: string): ModelDetailDto {
    const model = this.list().items.find((model) => model.id === id);
    if (!model) throw new PlatformError('MODEL_NOT_FOUND', '模型不存在', 404);
    return { ...model, revision: this.state.revision };
  }
  private credentialRef(input: ModelDiscovery, providerScope = false) {
    const existing = providerScope
      ? this.state.providers.find((provider) => provider.id === input.id)
      : this.state.entries.find((model) => model.id === input.id);
    let ref: string;
    if (input.credentialMode === 'environment') ref = input.envKeyRef!;
    else if (input.apiKey)
      ref = 'env:MODEL_WEB_' + crypto.randomUUID().replaceAll('-', '').toUpperCase() + '_TOKEN';
    else if (!input.clearApiKey && existing?.apiKeyRef.startsWith('env:MODEL_WEB_'))
      ref = existing.apiKeyRef;
    else ref = 'env:MODEL_WEB_' + input.id.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase() + '_EMPTY';
    return ref;
  }
  private draft(input: ModelProbe) {
    const ref = this.credentialRef(input);
    const { credentialMode: _, envKeyRef: __, apiKey: ___, clearApiKey: ____, ...config } = input;
    return modelConfigSchema.parse({ ...config, apiKeyRef: ref });
  }
  save(input: ModelWrite, updateId?: string) {
    return this.settings.run(async () => {
      if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
      input = modelWriteSchema.parse(input);
      if (input.expectedRevision !== this.state.revision)
        throw new PlatformError(
          'MODEL_REVISION_CONFLICT',
          '模型配置已变化，请重新打开编辑后保存',
          409,
        );
      const index = this.state.entries.findIndex((model) => model.id === input.id);
      if (updateId && (updateId !== input.id || index < 0))
        throw new PlatformError('MODEL_ID_IMMUTABLE', '模型不存在或 ID 被修改', 409);
      if (!updateId && index >= 0)
        throw new PlatformError('MODEL_ID_EXISTS', '模型 ID 已存在', 409);
      if (!updateId) this.assertModelIdNotArchived(input.id);
      if (input.id === 'local-demo' || this.internal.some((model) => model.id === input.id))
        throw new PlatformError('MODEL_ID_RESERVED', '该 ID 由演示运行时保留', 409);
      const model = this.draft(input);
      const binding = this.state.providerModels.find((item) => item.id === input.id);
      const providerId = binding?.providerId ?? input.id;
      if (!binding && this.state.archivedProviderIds.includes(providerId))
        throw new PlatformError(
          'MODEL_PROVIDER_ID_RETIRED',
          '该提供商 ID 已删除，请使用新的 ID',
          409,
        );
      const current = this.state.providers.find((item) => item.id === providerId);
      const shared =
        this.state.providerModels.filter((item) => item.providerId === providerId).length > 1;
      if (!binding && current)
        throw new PlatformError('MODEL_ID_EXISTS', '该 ID 已被提供商占用', 409);
      if (shared)
        throw new PlatformError('MODEL_PROVIDER_SHARED', '请从提供商页面管理共享连接和子模型', 409);
      const provider = modelProviderConfigSchema.parse({ ...model, id: providerId });
      const child = {
        id: input.id,
        providerId,
        name: input.name,
        model: input.model,
        protocol: undefined,
        maxOutputTokens: input.maxOutputTokens,
        thinkingMode: input.thinkingMode,
        enabled: input.enabled,
      };
      const next: ModelSettingsState = {
        ...this.state,
        providers: current
          ? this.state.providers.map((item) => (item.id === providerId ? provider : item))
          : [...this.state.providers, provider],
        providerModels: binding
          ? this.state.providerModels.map((item) => (item.id === input.id ? child : item))
          : [...this.state.providerModels, child],
        secrets: { ...this.state.secrets },
      };
      if (input.apiKey) next.secrets[model.apiKeyRef] = { modelId: model.id, value: input.apiKey };
      await this.commit(next);
      return this.list();
    });
  }
  private assertRevision(revision: number) {
    if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
    if (revision !== this.state.revision)
      throw new PlatformError(
        'MODEL_REVISION_CONFLICT',
        '提供商或模型已变化，请重新加载后保存',
        409,
      );
  }
  private assertModelIdNotArchived(id: string) {
    if (this.state.archivedModels.some((model) => model.id === id))
      throw new PlatformError('MODEL_ID_RETIRED', '该模型 ID 已保留给历史记录，请使用新的 ID', 409);
  }
  private async commit(next: ModelSettingsState, removal?: ModelRemoval) {
    next = {
      ...next,
      revision: this.state.revision + 1,
      entries: compileProviderModels(next.providers, next.providerModels),
    };
    const models = [...next.entries, ...this.internal];
    const publish = this.platform.prepareModels(models, next.archivedModels);
    await this.store.save(next, this.state.revision, this.settings.workerRevision(), removal);
    this.state = next;
    this.settings.publishWorkerRevision();
    this.credentials.publish(next.secrets);
    this.catalog.models = models;
    this.catalog.archivedModels = next.archivedModels;
    publish();
  }
  workerModels(): WorkerOptionsDto['models'] {
    return this.platform.workerOptions().models.map((option) => {
      const model = this.state.providerModels.find((item) => item.id === option.id);
      const provider = model && this.state.providers.find((item) => item.id === model.providerId);
      if (!provider || !model) return option;
      return {
        ...option,
        displayName: model.name,
        providerId: provider.id,
        providerName: provider.name,
        unavailableReason: !provider.enabled
          ? 'provider_disabled'
          : !model.enabled
            ? 'model_disabled'
            : !option.ready
              ? 'credentials_missing'
              : null,
      };
    });
  }
  providers(): ModelProviderListDto {
    const workers = this.settings.snapshot().workers.entries;
    return {
      revision: this.state.revision,
      items: this.state.providers.map((provider) => {
        const { apiKeyRef, ...config } = provider;
        const managed = apiKeyRef.startsWith('env:MODEL_WEB_');
        const children = this.state.providerModels.filter(
          (model) => model.providerId === provider.id,
        );
        return {
          ...config,
          credentialMode: managed ? ('managed' as const) : ('environment' as const),
          ...(managed ? {} : { envKeyRef: apiKeyRef }),
          hasManagedKey: managed && Boolean(this.state.secrets[apiKeyRef]),
          ready: provider.enabled && this.credentials.available(apiKeyRef),
          modelCount: children.length,
          enabledModelCount: children.filter((model) => model.enabled).length,
          workerCount: workers.filter((worker) =>
            children.some((model) => model.id === worker.modelId),
          ).length,
        };
      }),
    };
  }
  providerDetail(id: string): ModelProviderDetailDto {
    const provider = this.providers().items.find((item) => item.id === id);
    if (!provider) throw new PlatformError('MODEL_PROVIDER_NOT_FOUND', '模型提供商不存在', 404);
    const workers = this.settings.snapshot().workers.entries;
    return {
      ...provider,
      revision: this.state.revision,
      models: this.state.providerModels
        .filter((model) => model.providerId === id)
        .map((model) => ({
          ...model,
          effectiveProtocol: model.protocol ?? provider.protocol,
          ready: provider.ready && model.enabled,
          workerCount: workers.filter((worker) => worker.modelId === model.id).length,
        })),
    };
  }
  saveProvider(input: ModelProviderWrite, updateId?: string) {
    return this.settings.run(async () => {
      input = modelProviderWriteSchema.parse(input);
      this.assertRevision(input.expectedRevision);
      const current = this.state.providers.find((item) => item.id === input.id);
      if (updateId && (updateId !== input.id || !current))
        throw new PlatformError('MODEL_PROVIDER_ID_IMMUTABLE', '提供商不存在或 ID 被修改', 409);
      if (!updateId && current)
        throw new PlatformError('MODEL_PROVIDER_ID_EXISTS', '提供商 ID 已存在', 409);
      if (!updateId && this.state.archivedProviderIds.includes(input.id))
        throw new PlatformError(
          'MODEL_PROVIDER_ID_RETIRED',
          '该提供商 ID 已删除，请使用新的 ID',
          409,
        );
      const provider = modelProviderConfigSchema.parse({
        ...input,
        apiKeyRef: this.credentialRef(input, true),
      });
      const next = {
        ...this.state,
        providers: current
          ? this.state.providers.map((item) => (item.id === input.id ? provider : item))
          : [...this.state.providers, provider],
        secrets: { ...this.state.secrets },
      };
      if (input.apiKey)
        next.secrets[provider.apiKeyRef] = { providerId: provider.id, value: input.apiKey };
      await this.commit(next);
      return this.providerDetail(provider.id);
    });
  }
  saveProviderModel(providerId: string, input: ProviderModelWrite, updateId?: string) {
    return this.settings.run(async () => {
      input = providerModelWriteSchema.parse(input);
      this.assertRevision(input.expectedRevision);
      this.providerDetail(providerId);
      if (input.providerId !== providerId)
        throw new PlatformError('MODEL_PROVIDER_MISMATCH', '模型不属于当前提供商', 409);
      const current = this.state.providerModels.find((item) => item.id === input.id);
      if (updateId && (updateId !== input.id || current?.providerId !== providerId))
        throw new PlatformError('MODEL_ID_IMMUTABLE', '模型不存在或 ID 被修改', 409);
      if (
        !updateId &&
        (current || input.id === 'local-demo' || this.internal.some((item) => item.id === input.id))
      )
        throw new PlatformError('MODEL_ID_EXISTS', '模型 ID 已存在或被保留', 409);
      if (!updateId) this.assertModelIdNotArchived(input.id);
      if (
        this.state.providerModels.some(
          (item) =>
            item.providerId === providerId && item.model === input.model && item.id !== input.id,
        )
      )
        throw new PlatformError('MODEL_ID_EXISTS', '该提供商已接入此模型', 409);
      const { expectedRevision: _, ...model } = input;
      await this.commit({
        ...this.state,
        providerModels: current
          ? this.state.providerModels.map((item) => (item.id === input.id ? model : item))
          : [...this.state.providerModels, model],
      });
      return this.providerDetail(providerId);
    });
  }
  importProviderModels(providerId: string, input: ProviderModelImport) {
    return this.settings.run(async () => {
      input = providerModelImportSchema.parse(input);
      this.assertRevision(input.expectedRevision);
      this.providerDetail(providerId);
      const current = this.state.providerModels.filter((item) => item.providerId === providerId);
      const added = [...new Set(input.models)]
        .filter((model) => !current.some((item) => item.model === model))
        .map((model) => ({
          id: 'model-' + crypto.randomUUID(),
          providerId,
          model,
          name: model.slice(0, 100),
          enabled: true,
          maxOutputTokens: 4096,
        }));
      for (const model of added) this.assertModelIdNotArchived(model.id);
      if (added.length)
        await this.commit({
          ...this.state,
          providerModels: [...this.state.providerModels, ...added],
        });
      return this.providerDetail(providerId);
    });
  }
  private deletionScope({ providerId, modelId }: ModelRemoval) {
    const provider = this.providerDetail(providerId);
    const model = modelId ? provider.models.find((item) => item.id === modelId) : undefined;
    if (modelId && !model) throw new PlatformError('MODEL_NOT_FOUND', '模型不属于当前提供商', 404);
    const ids = new Set(model ? [model.id] : provider.models.map((child) => child.id));
    const workerConfig = this.settings.snapshot().workers;
    return {
      id: model?.id ?? provider.id,
      name: model?.name ?? provider.name,
      revision: provider.revision,
      workerRevision: workerConfig.revision,
      modelCount: provider.modelCount,
      workers: workerConfig.entries
        .filter((worker) => ids.has(worker.modelId))
        .map(({ id, name, status }) => ({ id, name, status })),
    };
  }
  async deletionPreview(target: ModelRemoval): Promise<ModelDeletionPreview> {
    return { ...this.deletionScope(target), ...(await this.store.historyStats(target)) };
  }
  removeProviderModel(providerId: string, modelId: string, input: ModelDeletionRequest) {
    return this.settings.run(async () => {
      const target = { providerId, modelId };
      this.assertDeletionRevision(input);
      if (this.deletionScope(target).workers.length)
        throw new PlatformError('MODEL_IN_USE', '请先更换仍绑定该模型的数字人的模型', 409);
      const { id, name, model } = this.state.entries.find((item) => item.id === modelId)!;
      await this.commit(
        {
          ...this.state,
          providerModels: this.state.providerModels.filter((item) => item.id !== modelId),
          archivedModels: [...this.state.archivedModels, { id, name, model }],
        },
        target,
      );
      return this.providerDetail(providerId);
    });
  }
  removeProvider(providerId: string, input: ModelDeletionRequest) {
    return this.settings.run(async () => {
      const target = { providerId };
      this.assertDeletionRevision(input);
      if (this.deletionScope(target).modelCount)
        throw new PlatformError('MODEL_PROVIDER_IN_USE', '请先取消接入该提供商下的全部模型', 409);
      await this.commit(
        {
          ...this.state,
          providers: this.state.providers.filter((item) => item.id !== providerId),
          archivedProviderIds: [...this.state.archivedProviderIds, providerId],
        },
        target,
      );
      return this.providers();
    });
  }
  private assertDeletionRevision(input: ModelDeletionRequest) {
    const { expectedRevision, expectedWorkerRevision } = modelDeletionRequestSchema.parse(input);
    this.assertRevision(expectedRevision);
    if (expectedWorkerRevision !== this.settings.workerRevision())
      throw new PlatformError('MODEL_REVISION_CONFLICT', '数字人配置或绑定已变化，请刷新范围', 409);
  }
  async probeProviderModel(providerId: string, modelId: string) {
    const provider = this.providerDetail(providerId);
    if (!provider.models.some((model) => model.id === modelId))
      throw new PlatformError('MODEL_NOT_FOUND', '模型不属于当前提供商', 404);
    const model = this.state.entries.find((item) => item.id === modelId);
    if (!model) throw new PlatformError('MODEL_NOT_FOUND', '模型不存在', 404);
    return this.testConnection(model);
  }
  async probe(input: ModelProbe) {
    input = modelProbeSchema.parse(input);
    return this.testConnection(this.draft(input), input.apiKey);
  }
  private async testConnection(model: ModelConfig, draftKey?: string) {
    if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
    if (!draftKey && !this.credentials.available(model.apiKeyRef))
      throw new PlatformError(
        'MODEL_NOT_CONFIGURED',
        '请填写 API Key 或配置所引用的服务端环境变量',
      );
    const controller = new AbortController();
    this.probes.add(controller);
    try {
      return await this.tester.test(
        model,
        draftKey,
        AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      );
    } catch (error) {
      if (controller.signal.aborted)
        throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
      if (error instanceof PlatformError) throw error;
      throw new PlatformError(
        'MODEL_CONNECTION_FAILED',
        '连接失败或超时，请检查接口、模型名和凭证',
      );
    } finally {
      this.probes.delete(controller);
    }
  }
  async discover(input: ModelDiscovery, providerScope = false) {
    if (this.stopped) throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
    input = modelDiscoverySchema.parse(input);
    const apiKeyRef = this.credentialRef(input, providerScope);
    if (!input.apiKey && !this.credentials.available(apiKeyRef))
      throw new PlatformError(
        'MODEL_NOT_CONFIGURED',
        '请填写 API Key 或配置所引用的服务端环境变量',
      );
    const controller = new AbortController();
    this.probes.add(controller);
    try {
      return await this.reader.list(
        { baseURL: input.baseURL, apiKeyRef },
        input.apiKey,
        AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      );
    } catch (error) {
      if (controller.signal.aborted)
        throw new PlatformError('SERVICE_STOPPING', '服务正在关闭', 503);
      if (error instanceof PlatformError) throw error;
      throw new PlatformError(
        'MODEL_DISCOVERY_FAILED',
        '获取模型失败或超时，可检查接口与凭证，或手动填写模型名称',
      );
    } finally {
      this.probes.delete(controller);
    }
  }
  async close() {
    this.stopped = true;
    for (const probe of this.probes) probe.abort();
    await this.settings.run(async () => {});
  }
}
