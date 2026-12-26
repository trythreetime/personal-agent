import type { ModelProviderConfig } from '../domain/model-providers.js';
import type { ProviderModelConfig } from '@digital-worker/contracts';
import type {
  CreateTask,
  EventInput,
  RunEvent,
  RunStatus,
  TaskDto,
  TaskFilters,
  TaskPage,
  HistoryWorker,
  Usage,
  SessionDto,
  SessionPage,
  SkillSource,
  ResetStatistics,
  FactoryResetMode,
  BackupSummary,
  BackupRestoreRequest,
  WorkerDto,
  ManagedPermissionPolicy,
} from '@digital-worker/contracts';
import type {
  Catalog,
  ExecutionPlan,
  ExecutionSnapshot,
  RuntimeResult,
  RuntimeTool,
  StoredRun,
  TaskRecord,
  UploadRecord,
  ConversationMessage,
  Skill,
  Worker,
  ModelConfig,
} from '../domain/index.js';
export interface ManagedSkillEntry extends SkillSource {
  workerIds: string[];
}
export interface SkillSettingsState {
  revision: number;
  entries: ManagedSkillEntry[];
}
export interface SkillSettingsStore {
  isRetired(id: string): Promise<boolean>;
  load(): Promise<SkillSettingsState | null>;
  save(state: SkillSettingsState): Promise<void>;
}
export interface WorkerSettingsState {
  revision: number;
  entries: Worker[];
}
export interface ManagementState {
  workers: WorkerSettingsState;
  skills: SkillSettingsState;
  mcp: McpSettingsState;
}
export interface ManagementStateStore {
  isIdRetired(kind: 'worker' | 'skill', id: string): Promise<boolean>;
  save(
    state: ManagementState,
    expected?: ConfigurationRevisions,
    options?: {
      factoryResetId: string;
      expectedStatistics: Pick<ResetStatistics, 'sessions' | 'tasks' | 'uploads'>;
    },
  ): Promise<void>;
}
export interface PreparedResetBackup {
  id: string;
  rollback(): Promise<void>;
  complete(): Promise<void>;
}
export interface FactoryResetBackup {
  prepare(mode?: FactoryResetMode): Promise<PreparedResetBackup>;
}
export interface RestorableBackup {
  summary: BackupSummary;
  version: string;
  wasCommitted(operationId: string): boolean;
  state: ManagementState;
  install(operationId: string): Promise<void>;
  commit(
    state: ManagementState,
    expected: Pick<BackupRestoreRequest, 'expectedRevisions' | 'expectedStatistics'>,
    operationId: string,
  ): Promise<void>;
  close(): Promise<void>;
}
export interface BackupRecoveryStore {
  list(): Promise<BackupSummary[]>;
  open(id: string): Promise<RestorableBackup>;
}
export interface ConfigurationRevisions {
  workers: number;
  skills: number;
  mcp: number;
}
export interface ManagementQueue {
  run<T>(action: () => Promise<T>): Promise<T>;
}
export interface PermissionSettingsState {
  revision: number;
  entries: ManagedPermissionPolicy[];
}
export interface PermissionSettingsStore {
  isRetired(id: string): Promise<boolean>;
  save(
    state: PermissionSettingsState,
    expectedRevision: number,
    expectedWorkerRevision: number,
    removedId?: string,
  ): Promise<void>;
}
export interface SkillCompiler {
  compile(source: SkillSource): Skill;
}
import type { McpServerConfig, McpToolInfo } from '@digital-worker/contracts';
import type { ToolDefinition } from '../domain/index.js';

export interface ManagedMcpEntry {
  name: string;
  config: McpServerConfig;
  workerIds: string[];
  configurationRevision?: number;
}
export interface McpSettingsState {
  revision: number;
  entries: ManagedMcpEntry[];
  secrets: Record<string, string>;
}
export interface McpSettingsStore {
  load(): Promise<McpSettingsState | null>;
  save(state: McpSettingsState): Promise<void>;
}
export interface McpToolBundle {
  tools: ToolDefinition[];
  info: McpToolInfo[];
  close(): Promise<void>;
}
export interface McpConnector {
  inspect(config: McpServerConfig, secrets: Record<string, string>): Promise<McpToolInfo[]>;
  prepare(config: McpServerConfig, secrets: Record<string, string>): Promise<McpToolBundle>;
}

export interface PlatformStore {
  archivedWorker(
    id: string,
  ): Promise<Pick<WorkerDto, 'id' | 'name' | 'role' | 'description' | 'modelName' | 'mode'> | null>;
  workerDeletionStats(
    id: string,
  ): Promise<{ sessions: number; tasks: number; pendingTasks: number }>;
  resetStatistics(): Promise<ResetStatistics>;
  importCatalog(catalog: Catalog): Promise<void>;
  saveUpload(record: UploadRecord): Promise<void>;
  getUpload(id: string): Promise<UploadRecord | null>;
  findByRequestKey(key: string): Promise<TaskRecord | null>;
  createTask(args: {
    id: string;
    sessionId: string;
    runId: string;
    requestKey: string;
    requestDigest: string;
    input: CreateTask;
    inheritUpload?: boolean;
    snapshot: ExecutionSnapshot;
  }): Promise<TaskDto>;
  getTask(id: string): Promise<TaskRecord | null>;
  listTasks(
    limit: number,
    offset: number,
    workerId?: string,
    sessionId?: string,
    filters?: TaskFilters,
  ): Promise<TaskPage>;
  historyWorkers(): Promise<HistoryWorker[]>;
  getSession(id: string): Promise<SessionDto | null>;
  updateSession(
    id: string,
    workerId: string,
    expectedRevision: number,
    change: {
      title?: string;
      pinned?: boolean;
      deletedAt?: string;
    },
  ): Promise<SessionDto>;
  listSessions(workerId: string, limit: number, offset: number, q?: string): Promise<SessionPage>;
  sessionHistory(sessionId: string, beforeTaskId: string): Promise<ConversationMessage[]>;
  getRun(id: string): Promise<StoredRun | null>;
  claimNext(): Promise<StoredRun | null>;
  appendEvent(runId: string, event: EventInput): Promise<RunEvent>;
  events(runId: string, after: number, limit: number): Promise<RunEvent[]>;
  lastSeq(runId: string): Promise<number>;
  finish(
    runId: string,
    status: Extract<RunStatus, 'succeeded' | 'failed' | 'cancelled'>,
    result: { output?: string; usage?: Usage; error?: { code: string; message: string } },
  ): Promise<void>;
  recordTool(args: {
    runId: string;
    callId: string;
    toolId: string;
    status: string;
    summary: string;
    durationMs: number;
  }): Promise<void>;
  toolCalls(
    runId: string,
  ): Promise<
    Array<{ callId: string; toolId: string; status: string; summary: string; durationMs: number }>
  >;
  recoverInterrupted(): Promise<void>;
  close(): void;
}
export interface FileStore {
  save(data: Uint8Array): Promise<{ storageKey: string; hash: string }>;
  remove(storageKey: string): Promise<void>;
  read(storageKey: string): Promise<string>;
  ensureWorkspace(workerId: string, taskId: string): Promise<void>;
}
export interface CredentialResolver {
  resolve(ref: string): string;
  available(ref: string): boolean;
}
export interface ModelSettingsState {
  revision: number;
  entries: ModelConfig[];
  providers: ModelProviderConfig[];
  providerModels: ProviderModelConfig[];
  archivedModels: NonNullable<Catalog['archivedModels']>;
  archivedProviderIds: string[];
  secrets: Record<
    string,
    { modelId: string; value: string } | { providerId: string; value: string }
  >;
}
export interface ModelRemoval {
  providerId: string;
  modelId?: string;
}
export interface ModelSettingsStore {
  historyStats(target: ModelRemoval): Promise<{ tasks: number; pendingTasks: number }>;
  save(
    state: ModelSettingsState,
    expectedRevision: number,
    expectedWorkerRevision: number,
    removal?: ModelRemoval,
  ): Promise<void>;
}
export interface ModelCredentials extends CredentialResolver {
  publish(secrets: ModelSettingsState['secrets']): void;
}
export interface ModelCatalogReader {
  list(
    connection: { baseURL: string; apiKeyRef: string },
    draftKey: string | undefined,
    signal: AbortSignal,
  ): Promise<import('@digital-worker/contracts').ModelDiscoveryResult>;
}
export interface ModelConnectionTester {
  test(
    model: ModelConfig,
    draftKey: string | undefined,
    signal: AbortSignal,
  ): Promise<import('@digital-worker/contracts').ModelProbeResult>;
}
export interface AgentRuntime {
  execute(
    plan: ExecutionPlan,
    tools: RuntimeTool[],
    emit: (event: Extract<EventInput, { type: 'output.delta' | 'usage.updated' }>) => Promise<void>,
    signal: AbortSignal,
  ): Promise<RuntimeResult>;
}
export interface Logger {
  info(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
}
