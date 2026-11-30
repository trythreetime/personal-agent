import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  AgentPlatform,
  McpManagement,
  SkillManagement,
  WorkerManagement,
  ManagementSettings,
  managedMcpTokenRef,
  type AgentRuntime,
  type CredentialResolver,
  type McpConnector,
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
} from '@digital-worker/infrastructure';
import { OpenAIAgentRuntime, McpToolRegistry } from '@digital-worker/agent-runtime';

export interface BootstrapOptions {
  root: string;
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  runtime?: AgentRuntime;
  limits?: { timeoutMs?: number; maxTurns?: number };
}
export async function bootstrap(options: BootstrapOptions) {
  const { root } = options;
  const env = options.env ?? process.env;
  const dataDir = options.dataDir ?? resolve(root, 'data');
  await mkdir(dataDir, { recursive: true });
  const loaded = await loadConfiguration(root, env);
  const { catalog } = loaded;
  const limits = { ...loaded.limits, ...options.limits };
  const files = new LocalFileStore(
    resolve(dataDir, 'uploads'),
    options.dataDir ? resolve(dataDir, 'workspaces') : resolve(root, 'workspaces'),
  );
  const credentials = new EnvironmentCredentials(env);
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
  const store = new SqlitePlatformStore(resolve(dataDir, 'platform.sqlite'));
  const settingsStore = store.managementSettings(catalog);
  let state;
  try {
    state = await settingsStore.load();
    if (!state) {
      const legacy = new LegacyManagementSettingsLoader(
        resolve(dataDir, 'management-settings.json'),
      );
      state = await legacy.load({
        workers: {
          revision: 0,
          entries: loaded.workerSources.map((worker) => ({
            ...worker,
            skillIds: [],
            mcpServerIds: [],
            toolIds: worker.toolIds.filter((id) => !id.startsWith('mcp_')),
          })),
        },
        skills: {
          revision: 0,
          entries: loaded.skillSources.map((source, i) => ({
            ...source,
            workerIds: catalog.workers
              .filter((worker) => worker.skillIds.includes(catalog.skills[i]!.id))
              .map((worker) => worker.id),
          })),
        },
        mcp: {
          revision: 0,
          secrets: {},
          entries: loaded.mcpServers.map((config) => ({
            config,
            name: config.id === 'reference' ? '内置资料服务' : config.id,
            workerIds: catalog.workers
              .filter((worker) => worker.mcpServerIds.includes(config.id))
              .map((worker) => worker.id),
          })),
        },
      });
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
  const workers = new WorkerManagement(settings, platform, skills, mcp);
  try {
    await skills.initialize([]);
    await mcp.initialize([]);
    await settings.commit(settings.snapshot());
    await platform.start();
    return { platform, store, limits, logger, mcp, skills, workers };
  } catch (error) {
    await workers.close();
    await skills.close();
    await mcp.close();
    store.close();
    throw error;
  }
}
