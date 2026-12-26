import {
  sqliteTable,
  text,
  integer,
  uniqueIndex,
  primaryKey,
  index,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import type { Catalog, ExecutionSnapshot } from '@digital-worker/core';
import type { RunStatus, Usage, RunEvent } from '@digital-worker/contracts';
export const workers = sqliteTable('digital_workers', {
  id: text().primaryKey(),
  data: text({ mode: 'json' }).$type<Catalog['workers'][number]>().notNull(),
  name: text(),
  role: text(),
  description: text(),
  instructions: text(),
  modelId: text().references(() => models.id),
  permissionPolicyId: text().references(() => policies.id),
  status: text().$type<'active' | 'disabled'>(),
  builtinToolIds: text({ mode: 'json' }).$type<string[]>(),
  position: integer().notNull().default(0),
  createdAt: text(),
  updatedAt: text(),
  managed: integer({ mode: 'boolean' }).notNull().default(false),
  deletedAt: text(),
});
export const models = sqliteTable('model_configs', {
  id: text().primaryKey(),
  data: text({ mode: 'json' }).$type<Catalog['models'][number]>().notNull(),
  managed: integer({ mode: 'boolean' }).notNull().default(false),
  deletedAt: text(),
});
export const modelSettings = sqliteTable('model_settings', {
  id: integer().primaryKey(),
  revision: integer().notNull(),
});
export const modelCredentials = sqliteTable('model_credentials', {
  ref: text().primaryKey(),
  modelId: text()
    .notNull()
    .references(() => models.id),
  value: text().notNull(),
});
export const modelProviders = sqliteTable('model_providers', {
  id: text().primaryKey(),
  data: text({ mode: 'json' })
    .$type<import('@digital-worker/core').ModelProviderConfig>()
    .notNull(),
  deletedAt: text(),
});
export const modelProviderModels = sqliteTable(
  'model_provider_models',
  {
    modelId: text()
      .primaryKey()
      .references(() => models.id),
    providerId: text()
      .notNull()
      .references(() => modelProviders.id),
    data: text({ mode: 'json' })
      .$type<import('@digital-worker/contracts').ProviderModelConfig>()
      .notNull(),
  },
  (t) => [index('model_provider_members').on(t.providerId)],
);
export const modelProviderCredentials = sqliteTable('model_provider_credentials', {
  ref: text().primaryKey(),
  providerId: text()
    .notNull()
    .references(() => modelProviders.id),
  value: text().notNull(),
});
export const skills = sqliteTable('skill_catalog', {
  id: text().primaryKey(),
  data: text({ mode: 'json' })
    .$type<Omit<Catalog['skills'][number], 'body' | 'resources'>>()
    .notNull(),
  name: text(),
  description: text(),
  document: text(),
  version: text(),
  position: integer().notNull().default(0),
  createdAt: text(),
  updatedAt: text(),
  managed: integer({ mode: 'boolean' }).notNull().default(false),
  deletedAt: text(),
});
export const policies = sqliteTable('permission_policies', {
  id: text().primaryKey(),
  data: text({ mode: 'json' }).$type<Catalog['policies'][number]>().notNull(),
  managed: integer({ mode: 'boolean' }).notNull().default(false),
});
export const skillResources = sqliteTable(
  'skill_resources',
  {
    skillId: text()
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    path: text().notNull(),
    content: text().notNull(),
    position: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.skillId, t.path] })],
);
export const workerSkills = sqliteTable(
  'worker_skills',
  {
    workerId: text()
      .notNull()
      .references(() => workers.id),
    skillId: text()
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workerId, t.skillId] }),
    index('skill_workers').on(t.skillId, t.position),
  ],
);
export const mcpServers = sqliteTable('mcp_servers', {
  id: text().primaryKey(),
  name: text().notNull(),
  transport: text().notNull(),
  connectionConfig: text({ mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  enabled: integer({ mode: 'boolean' }).notNull(),
  timeoutMs: integer().notNull(),
  configurationRevision: integer().notNull(),
  position: integer().notNull(),
  createdAt: text().notNull(),
  updatedAt: text().notNull(),
});
export const mcpAllowedTools = sqliteTable(
  'mcp_allowed_tools',
  {
    serverId: text()
      .notNull()
      .references(() => mcpServers.id, { onDelete: 'cascade' }),
    toolName: text().notNull(),
    position: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.serverId, t.toolName] })],
);
export const workerMcpServers = sqliteTable(
  'worker_mcp_servers',
  {
    workerId: text()
      .notNull()
      .references(() => workers.id),
    serverId: text()
      .notNull()
      .references(() => mcpServers.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workerId, t.serverId] }),
    index('mcp_workers').on(t.serverId, t.position),
  ],
);
export const mcpCredentials = sqliteTable('mcp_credentials', {
  serverId: text()
    .primaryKey()
    .references(() => mcpServers.id, { onDelete: 'cascade' }),
  value: text().notNull(),
});
export const configurationState = sqliteTable('configuration_state', {
  id: integer().primaryKey(),
  workersRevision: integer().notNull(),
  skillsRevision: integer().notNull(),
  mcpRevision: integer().notNull(),
  importSource: text().notNull(),
  initializedAt: text().notNull(),
  lastResetId: text(),
});
export const sessions = sqliteTable('sessions', {
  id: text().primaryKey(),
  workerId: text()
    .notNull()
    .references(() => workers.id),
  createdAt: text().notNull(),
  customTitle: text(),
  pinned: integer({ mode: 'boolean' }).notNull().default(false),
  deletedAt: text(),
  revision: integer().notNull().default(0),
});
export const uploads = sqliteTable('uploads', {
  id: text().primaryKey(),
  name: text().notNull(),
  size: integer().notNull(),
  storageKey: text().notNull(),
  hash: text().notNull(),
  taskId: text()
    .unique()
    .references((): AnySQLiteColumn => tasks.id),
  createdAt: text().notNull(),
});
export const tasks = sqliteTable('tasks', {
  id: text().primaryKey(),
  sessionId: text()
    .notNull()
    .references(() => sessions.id),
  workerId: text()
    .notNull()
    .references(() => workers.id),
  workerName: text().notNull(),
  uploadId: text().references(() => uploads.id),
  input: text().notNull(),
  requestKey: text().notNull().unique(),
  requestDigest: text().notNull(),
  createdAt: text().notNull(),
});
export const runs = sqliteTable(
  'agent_runs',
  {
    id: text().primaryKey(),
    taskId: text()
      .notNull()
      .references(() => tasks.id),
    attempt: integer().notNull().default(1),
    status: text().$type<RunStatus>().notNull(),
    snapshot: text({ mode: 'json' }).$type<ExecutionSnapshot>().notNull(),
    output: text(),
    usage: text({ mode: 'json' }).$type<Usage>().notNull(),
    error: text({ mode: 'json' }).$type<{ code: string; message: string }>(),
    createdAt: text().notNull(),
    startedAt: text(),
    endedAt: text(),
  },
  (t) => [uniqueIndex('run_attempt').on(t.taskId, t.attempt)],
);
export const messages = sqliteTable('messages', {
  id: text().primaryKey(),
  sessionId: text()
    .notNull()
    .references(() => sessions.id),
  taskId: text()
    .notNull()
    .references(() => tasks.id),
  role: text().notNull(),
  content: text().notNull(),
});
export const events = sqliteTable(
  'run_events',
  {
    runId: text()
      .notNull()
      .references(() => runs.id),
    seq: integer().notNull(),
    type: text().notNull(),
    data: text({ mode: 'json' }).$type<RunEvent>().notNull(),
  },
  (t) => [uniqueIndex('run_event_seq').on(t.runId, t.seq)],
);
export const toolCalls = sqliteTable('tool_calls', {
  callId: text().primaryKey(),
  runId: text()
    .notNull()
    .references(() => runs.id),
  toolId: text().notNull(),
  status: text().notNull(),
  summary: text().notNull(),
  durationMs: integer().notNull(),
});
