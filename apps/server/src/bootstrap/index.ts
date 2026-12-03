import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  AgentPlatform,
  McpManagement,
  SkillManagement,
  WorkerManagement,
  ManagementSettings,
  FactoryReset,
  BackupRestore,
  ModelManagement,
  PermissionManagement,
  initialPermissionPolicies,
  managedMcpTokenRef,
  type AgentRuntime,
  type CredentialResolver,
  type McpConnector,
  type ModelConnectionTester,
} from '@digital-worker/core';
import {
  loadConfiguration,
  SqlitePlatformStore,
  LocalFileStore,
  EnvironmentCredentials,
  builtinTools,
  createLogger,
  LocalSkillCompiler,
  LegacyManagementSettingsLoader,
  LocalFactoryResetBackup,
  LocalBackupRecovery,
  initialManagementState,
  ManagedModelCredentials,
  HttpModelCatalogReader,
} from '@digital-worker/infrastructure';
import {
  OpenAIAgentRuntime,
  McpToolRegistry,
  OpenAIModelTester,
} from '@digital-worker/agent-runtime';

export interface BootstrapOptions {
  root: string;
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  runtime?: AgentRuntime;
  modelTester?: ModelConnectionTester;
  limits?: { timeoutMs?: number; maxTurns?: number };
}
export async function bootstrap(options: BootstrapOptions) {
  const { root } = options;
  const env = options.env ?? process.env;
  const dataDir = options.dataDir ?? resolve(root, 'data');
  await mkdir(dataDir, { recursive: true });
  const store = new SqlitePlatformStore(resolve(dataDir, 'platform.sqlite'));
  const permissionStore = store.permissionSettings();
  let loaded, permissionState;
  try {
    const existing = permissionStore.load();
    loaded = await loadConfiguration(root, env, existing?.entries);
    permissionState =
      existing ?? permissionStore.initialize(initialPermissionPolicies(loaded.catalog.policies));
  } catch (error) {
    store.close();
    throw error;
  }
  const { catalog } = loaded;
  catalog.policies = permissionState.entries;
  const limits = { ...loaded.limits, ...options.limits };
  const uploadRoot = resolve(dataDir, 'uploads');
  const workspaceRoot = options.dataDir
    ? resolve(dataDir, 'workspaces')
    : resolve(root, 'workspaces');
  const files = new LocalFileStore(uploadRoot, workspaceRoot);
  const credentials = new ManagedModelCredentials(new EnvironmentCredentials(env));
  const logger = createLogger();
  const runtime = options.runtime ?? new OpenAIAgentRuntime(credentials);
  const scopedCredentials = (secrets: Record<string, string>): CredentialResolver => {
    const values = new Map(
      Object.entries(secrets).map(([id, token]) => [managedMcpTokenRef(id), token]),
    );
    return {
      available: (ref) => Boolean(values.get(ref)) || credentials.available(ref),
      resolve: (ref) => values.get(ref) ?? credentials.resolve(ref),
    };
  };
  const connector: McpConnector = {
    async inspect(config, secrets) {
      const registry = new McpToolRegistry([], scopedCredentials(secrets), root);
      try {
        return await registry.inspect(config);
      } finally {
        await registry.close();
      }
    },
    async prepare(config, secrets) {
      const registry = new McpToolRegistry([config], scopedCredentials(secrets), root);
      try {
        const tools = await registry.discover();
        return {
          tools,
          info: tools.map((tool) => ({
            id: tool.id,
            name: tool.source!.toolName,
            description: tool.description,
            readOnly: true,
            supported: true,
            inputSchema: tool.inputSchema!,
          })),
          close: () => registry.close(),
        };
      } catch (error) {
        await registry.close();
        throw error;
      }
    },
  };
  const settingsStore = store.managementSettings(catalog);
  const resetBackup = new LocalFactoryResetBackup(
    dataDir,
    uploadRoot,
    workspaceRoot,
    (path) => store.backup(path),
    () => store.lastResetId(),
  );
  const defaults = initialManagementState(loaded);
  const backupRecovery = new LocalBackupRecovery(dataDir, resetBackup, store, catalog);
  let state;
  let modelState;
  try {
    await resetBackup.recover();
    await backupRecovery.recoverStaging();
    modelState = await store
      .modelSettings()
      .initialize(catalog.models.filter((model) => model.provider !== 'demo'));
    catalog.models = [
      ...modelState.entries,
      ...catalog.models.filter((model) => model.provider === 'demo'),
    ];
    catalog.archivedModels = modelState.archivedModels;
    credentials.publish(modelState.secrets);
    state = await settingsStore.load();
    if (!state) {
      const legacy = new LegacyManagementSettingsLoader(
        resolve(dataDir, 'management-settings.json'),
      );
      state = await legacy.load(defaults);
      settingsStore.importSource = legacy.source;
    }
  } catch (error) {
    store.close();
    throw error;
  }
  const settings = new ManagementSettings(settingsStore, state);
  const baseCatalog = {
    ...catalog,
    workers: state.workers.entries.map((worker) => ({
      ...worker,
      mcpServerIds: [],
      skillIds: [],
      toolIds: worker.toolIds.filter((id) => !id.startsWith('mcp_')),
    })),
    policies: catalog.policies.map((policy) => ({
      ...policy,
      allowedToolIds: policy.allowedToolIds.filter((id) => !id.startsWith('mcp_')),
    })),
  };
  let platform: AgentPlatform;
  try {
    platform = new AgentPlatform({
      catalog: baseCatalog,
      limits,
      store,
      files,
      credentials,
      logger,
      runtime,
      tools: builtinTools(store, files),
      executionModelId: env.AGENT_DEMO_MODE === 'true' ? 'local-demo' : undefined,
    });
  } catch (error) {
    store.close();
    throw error;
  }
  const mcp = new McpManagement(settings.mcpStore(), connector, platform, settings);
  const skills = new SkillManagement(
    settings.skillStore(),
    new LocalSkillCompiler(),
    platform,
    settings,
  );
  const models = new ModelManagement(
    store.modelSettings(),
    settings,
    platform,
    credentials,
    options.modelTester ?? new OpenAIModelTester(credentials),
    modelState,
    catalog,
    new HttpModelCatalogReader(credentials),
  );
  const workers = new WorkerManagement(settings, platform, skills, mcp, () =>
    models.workerModels(),
  );
  const permissions = new PermissionManagement(
    permissionStore,
    settings,
    platform,
    skills,
    permissionState,
    catalog,
  );
  const factoryReset = new FactoryReset(
    settings,
    platform,
    store,
    skills,
    mcp,
    resetBackup,
    defaults,
    catalog,
  );
  const backupRestore = new BackupRestore(
    settings,
    platform,
    store,
    skills,
    mcp,
    resetBackup,
    backupRecovery,
    catalog,
  );
  try {
    await skills.initialize([]);
    await mcp.initialize([]);
    await settings.commit(settings.snapshot());
    await platform.start();
    return {
      platform,
      store,
      limits,
      logger,
      mcp,
      skills,
      workers,
      permissions,
      models,
      factoryReset,
      backupRestore,
    };
  } catch (error) {
    await factoryReset.close();
    await models.close();
    await backupRestore.close();
    await workers.close();
    await permissions.close();
    await skills.close();
    await mcp.close();
    store.close();
    throw error;
  }
}
