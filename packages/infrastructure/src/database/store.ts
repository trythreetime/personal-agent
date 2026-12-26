import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  lt,
  isNull,
  max,
  inArray,
  isNotNull,
  ne,
  sql,
} from 'drizzle-orm';
import { readFileSync, readdirSync, chmodSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  emptyUsage,
  PlatformError,
  modelDisplayName,
  type PlatformStore,
  type Catalog,
  type UploadRecord,
  type StoredRun,
  type TaskRecord,
  type ManagementState,
} from '@digital-worker/core';
import {
  isTerminal,
  type EventInput,
  type RunEvent,
  type RunStatus,
  type Usage,
  type SessionDto,
  type TaskFilters,
  type BackupRestoreRequest,
} from '@digital-worker/contracts';
import * as s from './schema/index.js';
import { SqliteManagementSettingsStore } from './management-settings.js';
import { SqliteModelSettingsStore } from './model-settings.js';
import { SqlitePermissionSettingsStore } from './permission-settings.js';

const restoreTables = [
  'digital_workers',
  'skill_catalog',
  'skill_resources',
  'worker_skills',
  'mcp_servers',
  'mcp_allowed_tools',
  'worker_mcp_servers',
  'mcp_credentials',
  'configuration_state',
  'sessions',
  'uploads',
  'tasks',
  'agent_runs',
  'messages',
  'run_events',
  'tool_calls',
] as const;

export class SqlitePlatformStore implements PlatformStore {
  private client;
  private db;
  constructor(path: string) {
    this.client = new Database(path);
    chmodSync(path, 0o600);
    this.client.pragma('foreign_keys = ON');
    this.client.pragma('journal_mode = WAL');
    this.client.pragma('busy_timeout = 5000');
    for (const suffix of ['-wal', '-shm'])
      if (existsSync(path + suffix)) chmodSync(path + suffix, 0o600);
    this.db = drizzle(this.client);
    this.client.exec(
      'CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, hash TEXT NOT NULL)',
    );
    const migrationRoot = new URL('../../migrations/', import.meta.url);
    const names = readdirSync(migrationRoot)
      .filter((name) => /^\d{4}_.+\.sql$/.test(name))
      .sort();
    const ids = new Set<string>();
    this.client.pragma('foreign_keys = OFF');
    try {
      this.client.transaction(() => {
        for (const name of names) {
          const id = name.slice(0, 4);
          if (ids.has(id)) throw new Error('迁移编号重复');
          ids.add(id);
          const source = readFileSync(new URL(name, migrationRoot), 'utf8');
          const hash = createHash('sha256').update(source).digest('hex');
          const applied = this.client
            .prepare('SELECT hash FROM _migrations WHERE id = ?')
            .get(id) as { hash: string } | undefined;
          if (applied && applied.hash !== hash)
            throw new Error('已应用迁移内容变化，请增加新的迁移');
          if (!applied) {
            this.client.exec(source);
            this.client.prepare('INSERT INTO _migrations VALUES (?, ?)').run(id, hash);
          }
        }
        const violations = this.client.pragma('foreign_key_check') as unknown[];
        if (violations.length) throw new Error('数据库迁移外键校验失败');
      })();
    } catch (error) {
      this.client.close();
      throw error;
    } finally {
      if (this.client.open) this.client.pragma('foreign_keys = ON');
    }
  }
  managementSettings(catalog: Pick<Catalog, 'models' | 'policies'>) {
    return new SqliteManagementSettingsStore(this.client, catalog);
  }
  modelSettings() {
    return new SqliteModelSettingsStore(this.client);
  }
  permissionSettings() {
    return new SqlitePermissionSettingsStore(this.client);
  }
  inspectBackup() {
    const entries = this.client
      .prepare("SELECT type,name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'")
      .all() as Array<{ type: string; name: string }>;
    const tables = new Set<string>([
      ...restoreTables,
      'model_configs',
      'permission_policies',
      'permission_settings',
      '_migrations',
      'model_settings',
      'model_credentials',
      'model_providers',
      'model_provider_models',
      'model_provider_credentials',
    ]);
    if (
      entries.filter((entry) => entry.type === 'table').length !== tables.size ||
      entries.some(
        (entry) => entry.type !== 'index' && (entry.type !== 'table' || !tables.has(entry.name)),
      ) ||
      JSON.stringify(this.client.pragma('quick_check')) !==
        JSON.stringify([{ quick_check: 'ok' }]) ||
      (this.client.pragma('foreign_key_check') as unknown[]).length
    )
      throw new Error('Unsupported or damaged backup database');
    const migrations = this.client
      .prepare('SELECT id FROM _migrations ORDER BY id')
      .all() as Array<{ id: string }>;
    const expected = readdirSync(new URL('../../migrations/', import.meta.url))
      .filter((name) => /^\d{4}_.+\.sql$/.test(name))
      .map((name) => name.slice(0, 4))
      .sort();
    if (JSON.stringify(migrations.map((row) => row.id)) !== JSON.stringify(expected))
      throw new Error('Unsupported migration version');
    for (const [table, columns] of [
      ['agent_runs', ['snapshot', 'usage', 'error']],
      ['run_events', ['data']],
      ['digital_workers', ['data']],
      ['model_configs', ['data']],
      ['model_providers', ['data']],
      ['model_provider_models', ['data']],
      ['permission_policies', ['data']],
    ] as const)
      for (const row of this.client
        .prepare(`SELECT ${columns.join(',')} FROM ${table}`)
        .all() as Record<string, unknown>[])
        for (const column of columns) if (row[column] !== null) JSON.parse(String(row[column]));
    return this.client.prepare('SELECT storageKey,hash,size FROM uploads').all() as Array<{
      storageKey: string;
      hash: string;
      size: number;
    }>;
  }
  async restoreBackup(
    path: string,
    next: ManagementState,
    expected: Pick<BackupRestoreRequest, 'expectedRevisions' | 'expectedStatistics'>,
    operationId: string,
  ) {
    this.client.prepare('ATTACH DATABASE ? AS restore_source').run(path);
    try {
      this.client
        .transaction(() => {
          const marker = this.client
            .prepare(
              'SELECT workersRevision,skillsRevision,mcpRevision FROM configuration_state WHERE id=1',
            )
            .get() as Record<string, number>;
          for (const [key, value] of Object.entries(expected.expectedRevisions))
            if (marker[key + 'Revision'] !== value)
              throw new PlatformError(
                'RESTORE_REVISION_CONFLICT',
                '配置已变化，请重新预览恢复范围',
                409,
              );
          for (const [table, value] of Object.entries(expected.expectedStatistics))
            if (
              (
                this.client.prepare(`SELECT count(*) AS count FROM ${table}`).get() as {
                  count: number;
                }
              ).count !== value
            )
              throw new PlatformError(
                'RESTORE_PREVIEW_CHANGED',
                '数据数量已变化，请重新预览恢复范围',
                409,
              );
          if (
            this.client
              .prepare("SELECT id FROM agent_runs WHERE status IN ('running','queued') LIMIT 1")
              .get()
          )
            throw new PlatformError('RESET_BUSY', '有活动或排队任务，暂时无法恢复备份', 409);
          const sourceMigrations = this.client
            .prepare('SELECT * FROM restore_source._migrations ORDER BY id')
            .all();
          if (
            JSON.stringify(sourceMigrations) !==
            JSON.stringify(this.client.prepare('SELECT * FROM _migrations ORDER BY id').all())
          )
            throw new Error('Backup migration mismatch');
          this.client.pragma('defer_foreign_keys = ON');
          // Current environment owns both catalogs. Import missing foreign-key targets for history.
          for (const table of ['model_configs', 'permission_policies'])
            this.client
              .prepare(
                `INSERT INTO ${table}(id,data) SELECT id,data FROM restore_source.${table}
               WHERE true ON CONFLICT(id) DO NOTHING`,
              )
              .run();
          for (const table of [...restoreTables].reverse())
            this.client.prepare(`DELETE FROM ${table}`).run();
          for (const table of restoreTables) {
            const columns = (
              this.client.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
            )
              .map((column) => '"' + column.name + '"')
              .join(',');
            this.client
              .prepare(
                `INSERT INTO ${table} (${columns}) SELECT ${columns} FROM restore_source.${table} ORDER BY rowid`,
              )
              .run();
          }
          this.client
            .prepare(
              'UPDATE configuration_state SET workersRevision=?,skillsRevision=?,mcpRevision=?,lastResetId=? WHERE id=1',
            )
            .run(next.workers.revision, next.skills.revision, next.mcp.revision, operationId);
          this.client
            .prepare('UPDATE mcp_servers SET configurationRevision=?')
            .run(next.mcp.revision);
          if ((this.client.pragma('foreign_key_check') as unknown[]).length)
            throw new Error('Restored foreign keys invalid');
        })
        .immediate();
    } catch (error) {
      if (error instanceof PlatformError) throw error;
      throw new PlatformError('BACKUP_RESTORE_FAILED', '备份数据库恢复失败，当前数据库未变更', 500);
    } finally {
      this.client.exec('DETACH DATABASE restore_source');
    }
  }
  async resetStatistics() {
    const count = (table: string) =>
      (this.client.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number })
        .count;
    return {
      sessions: count('sessions'),
      tasks: count('tasks'),
      uploads: count('uploads'),
      pendingRuns: (
        this.client
          .prepare("SELECT count(*) AS count FROM agent_runs WHERE status IN ('running','queued')")
          .get() as { count: number }
      ).count,
    };
  }
  async archivedWorker(id: string): ReturnType<PlatformStore['archivedWorker']> {
    const row = this.client
      .prepare(
        'SELECT * FROM digital_workers WHERE id=? AND (deletedAt IS NOT NULL OR (managed=0 AND EXISTS(SELECT 1 FROM sessions WHERE sessions.workerId=digital_workers.id)))',
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const legacy = JSON.parse(String(row.data)) as Record<string, unknown>;
    const field = (key: string) =>
      typeof row[key] === 'string'
        ? String(row[key])
        : typeof legacy[key] === 'string'
          ? String(legacy[key])
          : '';
    const modelRow = this.client
      .prepare('SELECT data FROM model_configs WHERE id=?')
      .get(field('modelId')) as { data: string } | undefined;
    const model = modelRow ? (JSON.parse(modelRow.data) as Record<string, unknown>) : {};
    return {
      id,
      name: field('name') || id,
      role: field('role'),
      description: field('description'),
      modelName: modelDisplayName(
        typeof model.name === 'string' ? model.name : field('modelId'),
        typeof model.model === 'string' ? model.model : undefined,
      ),
      mode: model.provider === 'demo' ? 'demo' : 'live',
    };
  }
  async workerDeletionStats(id: string) {
    const sessions = (
      this.client.prepare('SELECT count(*) AS count FROM sessions WHERE workerId=?').get(id) as {
        count: number;
      }
    ).count;
    const tasks = (
      this.client.prepare('SELECT count(*) AS count FROM tasks WHERE workerId=?').get(id) as {
        count: number;
      }
    ).count;
    const pendingTasks = (
      this.client
        .prepare(
          "SELECT count(*) AS count FROM agent_runs JOIN tasks ON tasks.id=agent_runs.taskId WHERE tasks.workerId=? AND agent_runs.status IN ('running','queued')",
        )
        .get(id) as { count: number }
    ).count;
    return { sessions, tasks, pendingTasks };
  }
  async backup(path: string) {
    await this.client.backup(path);
    chmodSync(path, 0o600);
  }
  lastResetId() {
    return (
      (
        this.client.prepare('SELECT lastResetId FROM configuration_state WHERE id=1').get() as
          | { lastResetId: string | null }
          | undefined
      )?.lastResetId ?? null
    );
  }
  async importCatalog(c: Catalog) {
    this.db.transaction((tx) => {
      for (const w of c.workers)
        tx.insert(s.workers)
          .values({ id: w.id, data: w })
          .onConflictDoUpdate({
            target: s.workers.id,
            set: { data: w },
            setWhere: eq(s.workers.managed, false),
          })
          .run();
      for (const m of c.models)
        tx.insert(s.models)
          .values({ id: m.id, data: m })
          .onConflictDoUpdate({ target: s.models.id, set: { data: m } })
          .run();
      for (const p of c.policies)
        tx.insert(s.policies)
          .values({ id: p.id, data: p })
          .onConflictDoNothing({ target: s.policies.id })
          .run();
      for (const { body: _, resources: __, ...skill } of c.skills)
        tx.insert(s.skills)
          .values({ id: skill.id, data: skill })
          .onConflictDoUpdate({
            target: s.skills.id,
            set: { data: skill },
            setWhere: eq(s.skills.managed, false),
          })
          .run();
    });
  }
  async saveUpload(record: UploadRecord) {
    this.db.insert(s.uploads).values(record).run();
  }
  async getUpload(id: string) {
    return this.db.select().from(s.uploads).where(eq(s.uploads.id, id)).get() ?? null;
  }
  private task(id: string): TaskRecord | null {
    const t = this.db.select().from(s.tasks).where(eq(s.tasks.id, id)).get();
    if (!t) return null;
    const upload = t.uploadId
      ? this.db.select().from(s.uploads).where(eq(s.uploads.id, t.uploadId)).get()
      : null;
    const {
      snapshot: _,
      attempt: __,
      ...run
    } = this.db.select().from(s.runs).where(eq(s.runs.taskId, id)).get()!;
    return {
      ...t,
      upload: upload
        ? { id: upload.id, name: upload.name, size: upload.size, createdAt: upload.createdAt }
        : null,
      run,
    };
  }
  async findByRequestKey(key: string) {
    const t = this.db.select().from(s.tasks).where(eq(s.tasks.requestKey, key)).get();
    return t ? this.task(t.id) : null;
  }
  async createTask(args: Parameters<PlatformStore['createTask']>[0]) {
    return this.db.transaction((tx) => {
      const previous = tx
        .select()
        .from(s.tasks)
        .where(eq(s.tasks.requestKey, args.requestKey))
        .get();
      if (previous) {
        if (previous.requestDigest !== args.requestDigest)
          throw new PlatformError('IDEMPOTENCY_CONFLICT', '提交标识已用于其他内容', 409);
        return this.task(previous.id)!;
      }
      if (
        this.client
          .prepare('SELECT id FROM digital_workers WHERE id=? AND deletedAt IS NOT NULL')
          .get(args.input.workerId)
      )
        throw new PlatformError('WORKER_DELETED', '数字人已删除，不能创建新任务', 409);
      if (args.input.sessionId) {
        const session = tx.select().from(s.sessions).where(eq(s.sessions.id, args.sessionId)).get();
        if (!session) throw new PlatformError('NOT_FOUND', '会话不存在', 404);
        if (session.workerId !== args.input.workerId)
          throw new PlatformError('SESSION_NOT_AUTHORIZED', '会话不属于当前数字人', 403);
        if (session.deletedAt)
          throw new PlatformError('SESSION_DELETED', '会话已删除，仅可查看历史', 409);
        const busy = tx
          .select({ id: s.runs.id })
          .from(s.runs)
          .innerJoin(s.tasks, eq(s.tasks.id, s.runs.taskId))
          .where(
            and(
              eq(s.tasks.sessionId, args.sessionId),
              inArray(s.runs.status, ['queued', 'running']),
            ),
          )
          .get();
        if (busy)
          throw new PlatformError('SESSION_BUSY', '当前会话正在回复，请等待完成后再发送', 409);
      }
      const inherited =
        args.input.sessionId && !args.input.uploadId && args.inheritUpload !== false
          ? tx
              .select({ uploadId: s.tasks.uploadId })
              .from(s.tasks)
              .where(and(eq(s.tasks.sessionId, args.sessionId), isNotNull(s.tasks.uploadId)))
              .orderBy(desc(s.tasks.createdAt), desc(sql`tasks.rowid`))
              .get()?.uploadId
          : null;
      const uploadId = args.input.uploadId ?? inherited;
      const upload = uploadId
        ? tx.select().from(s.uploads).where(eq(s.uploads.id, uploadId)).get()
        : null;
      if (uploadId && !upload) throw new PlatformError('NOT_FOUND', '上传文件不存在', 404);
      if (upload?.taskId) {
        const owner = tx.select().from(s.tasks).where(eq(s.tasks.id, upload.taskId)).get();
        if (
          !args.input.sessionId ||
          owner?.sessionId !== args.sessionId ||
          owner.workerId !== args.input.workerId
        )
          throw new PlatformError('UPLOAD_ALREADY_BOUND', '文件属于其他会话，请重新上传', 409);
      }
      const createdAt = new Date().toISOString();
      // Managed workers may be created after startup. Keep the FK catalog cache
      // in the same transaction as the first task, without rewriting old snapshots.
      tx.insert(s.workers)
        .values({ id: args.snapshot.worker.id, data: args.snapshot.worker })
        .onConflictDoUpdate({
          target: s.workers.id,
          set: { data: args.snapshot.worker },
          setWhere: eq(s.workers.managed, false),
        })
        .run();
      if (!args.input.sessionId)
        tx.insert(s.sessions)
          .values({ id: args.sessionId, workerId: args.input.workerId, createdAt })
          .run();
      else
        tx.update(s.sessions)
          .set({ revision: sql`revision + 1` })
          .where(eq(s.sessions.id, args.sessionId))
          .run();
      tx.insert(s.tasks)
        .values({
          id: args.id,
          sessionId: args.sessionId,
          workerId: args.input.workerId,
          workerName: args.snapshot.worker.name,
          uploadId: upload?.id ?? null,
          input: args.input.input,
          requestKey: args.requestKey,
          requestDigest: args.requestDigest,
          createdAt,
        })
        .run();
      if (upload && !upload.taskId)
        tx.update(s.uploads).set({ taskId: args.id }).where(eq(s.uploads.id, upload.id)).run();
      tx.insert(s.runs)
        .values({
          id: args.runId,
          taskId: args.id,
          status: 'queued',
          snapshot: args.snapshot,
          usage: emptyUsage(),
          createdAt,
        })
        .run();
      tx.insert(s.messages)
        .values({
          id: crypto.randomUUID(),
          sessionId: args.sessionId,
          taskId: args.id,
          role: 'user',
          content: args.input.input,
        })
        .run();
      this.append(args.runId, { type: 'run.queued', payload: {} });
      return this.task(args.id)!;
    });
  }
  async getTask(id: string) {
    return this.task(id);
  }
  async historyWorkers() {
    // A renamed or removed worker remains selectable by the name on its last task.
    return this.db
      .select({ id: s.tasks.workerId, name: s.tasks.workerName })
      .from(s.tasks)
      .where(sql`tasks.rowid IN (SELECT MAX(rowid) FROM tasks GROUP BY workerId)`)
      .orderBy(s.tasks.workerName, s.tasks.workerId)
      .all();
  }
  async listTasks(
    limit: number,
    offset: number,
    workerId?: string,
    sessionId?: string,
    filters: TaskFilters = {},
  ) {
    const { q, status, from, to, focusTaskId } = filters;
    if (focusTaskId) {
      const target = this.db
        .select({ createdAt: s.tasks.createdAt, row: sql<number>`tasks.rowid` })
        .from(s.tasks)
        .where(
          and(
            eq(s.tasks.id, focusTaskId),
            eq(s.tasks.sessionId, sessionId!),
            workerId ? eq(s.tasks.workerId, workerId) : undefined,
          ),
        )
        .get();
      if (!target) throw new PlatformError('NOT_FOUND', '当前会话中找不到这条任务', 404);
      // Same ordering as the list, including ties within a millisecond.
      const newer = this.db
        .select({ n: count() })
        .from(s.tasks)
        .where(
          and(
            eq(s.tasks.sessionId, sessionId!),
            sql`(tasks.createdAt, tasks.rowid) > (${target.createdAt}, ${target.row})`,
          ),
        )
        .get()!.n;
      offset = Math.max(0, newer + 1 - limit);
    }
    const filter = and(
      workerId ? eq(s.tasks.workerId, workerId) : undefined,
      sessionId ? eq(s.tasks.sessionId, sessionId) : undefined,
      status ? eq(s.runs.status, status) : undefined,
      from ? gte(s.tasks.createdAt, from) : undefined,
      to ? lt(s.tasks.createdAt, to) : undefined,
      q
        ? sql`(instr(lower(${s.tasks.input}), lower(${q})) > 0
          OR instr(lower(${s.uploads.name}), lower(${q})) > 0
          OR instr(lower(${s.runs.output}), lower(${q})) > 0)`
        : undefined,
    );
    const total = this.db
      .select({ n: count() })
      .from(s.tasks)
      .innerJoin(s.runs, eq(s.runs.taskId, s.tasks.id))
      .leftJoin(s.uploads, eq(s.uploads.id, s.tasks.uploadId))
      .where(filter)
      .get()!.n;
    // Avoid loading potentially large execution snapshots for every list row.
    const items = this.db
      .select({
        id: s.tasks.id,
        sessionId: s.tasks.sessionId,
        workerId: s.tasks.workerId,
        workerName: s.tasks.workerName,
        input: s.tasks.input,
        createdAt: s.tasks.createdAt,
        readOnly:
          sql`${s.sessions.deletedAt} IS NOT NULL OR ${s.workers.deletedAt} IS NOT NULL`.mapWith(
            Boolean,
          ),
        upload: {
          id: s.uploads.id,
          name: s.uploads.name,
          size: s.uploads.size,
          createdAt: s.uploads.createdAt,
        },
        run: {
          id: s.runs.id,
          taskId: s.runs.taskId,
          status: s.runs.status,
          output: s.runs.output,
          usage: s.runs.usage,
          error: s.runs.error,
          createdAt: s.runs.createdAt,
          startedAt: s.runs.startedAt,
          endedAt: s.runs.endedAt,
        },
      })
      .from(s.tasks)
      .innerJoin(s.runs, eq(s.runs.taskId, s.tasks.id))
      .innerJoin(s.sessions, eq(s.sessions.id, s.tasks.sessionId))
      .innerJoin(s.workers, eq(s.workers.id, s.tasks.workerId))
      .leftJoin(s.uploads, eq(s.uploads.id, s.tasks.uploadId))
      .where(filter)
      .orderBy(desc(s.tasks.createdAt), desc(sql`tasks.rowid`))
      .limit(limit)
      .offset(offset)
      .all();
    return { items, total, offset };
  }
  private sessionTitle() {
    return sql<string>`coalesce(sessions.customTitle, (select substr(input, 1, 40) from tasks where sessionId = sessions.id order by createdAt asc, rowid asc limit 1), '新会话')`;
  }
  private sessionQuery() {
    return this.db
      .select({
        id: s.sessions.id,
        workerId: s.sessions.workerId,
        createdAt: s.sessions.createdAt,
        title: this.sessionTitle(),
        revision: s.sessions.revision,
        pinned: s.sessions.pinned,
        deleted: sql`${s.sessions.deletedAt} is not null`.mapWith(Boolean),
        updatedAt:
          sql<string>`coalesce((select max(createdAt) from tasks where sessionId = sessions.id), sessions.createdAt)`.as(
            'updated_at',
          ),
        taskCount: sql<number>`(select count(*) from tasks where sessionId = sessions.id)`,
        lastStatus: sql<
          SessionDto['lastStatus']
        >`coalesce((select r.status from agent_runs r join tasks t on r.taskId=t.id where t.sessionId=sessions.id order by t.createdAt desc, t.rowid desc limit 1), 'queued')`,
      })
      .from(s.sessions);
  }
  async getSession(id: string) {
    return this.sessionQuery().where(eq(s.sessions.id, id)).get() ?? null;
  }
  async updateSession(
    id: string,
    workerId: string,
    expectedRevision: number,
    change: Parameters<PlatformStore['updateSession']>[3],
  ) {
    return this.db.transaction(
      (tx) => {
        if (
          change.deletedAt &&
          tx
            .select({ id: s.runs.id })
            .from(s.runs)
            .innerJoin(s.tasks, eq(s.tasks.id, s.runs.taskId))
            .where(and(eq(s.tasks.sessionId, id), inArray(s.runs.status, ['queued', 'running'])))
            .get()
        )
          throw new PlatformError('SESSION_BUSY', '会话有活动或排队任务，请先停止或等待完成', 409);
        const result = tx
          .update(s.sessions)
          .set({
            customTitle: change.title,
            pinned: change.pinned,
            deletedAt: change.deletedAt,
            revision: expectedRevision + 1,
          })
          .where(
            and(
              eq(s.sessions.id, id),
              eq(s.sessions.workerId, workerId),
              isNull(s.sessions.deletedAt),
              eq(s.sessions.revision, expectedRevision),
              sql`exists (select 1 from digital_workers where id = ${workerId} and deletedAt is null)`,
            ),
          )
          .run();
        if (!result.changes)
          throw new PlatformError('SESSION_CONFLICT', '会话已变化，请刷新后重试', 409);
        return this.sessionQuery().where(eq(s.sessions.id, id)).get()!;
      },
      { behavior: 'immediate' },
    );
  }
  async listSessions(workerId: string, limit: number, offset: number, q?: string) {
    const filter = and(
      eq(s.sessions.workerId, workerId),
      isNull(s.sessions.deletedAt),
      q ? sql`instr(lower(${this.sessionTitle()}), lower(${q})) > 0` : undefined,
    );
    return {
      items: this.sessionQuery()
        .where(filter)
        .orderBy(desc(s.sessions.pinned), desc(sql`updated_at`), desc(s.sessions.id))
        .limit(limit)
        .offset(offset)
        .all(),
      total: this.db.select({ n: count() }).from(s.sessions).where(filter).get()!.n,
    };
  }
  async sessionHistory(sessionId: string, beforeTaskId: string) {
    const rows = this.db
      .select({ role: s.messages.role, content: s.messages.content })
      .from(s.messages)
      .innerJoin(s.tasks, eq(s.tasks.id, s.messages.taskId))
      .innerJoin(s.runs, eq(s.runs.taskId, s.tasks.id))
      .where(
        and(
          eq(s.messages.sessionId, sessionId),
          ne(s.tasks.id, beforeTaskId),
          eq(s.runs.status, 'succeeded'),
        ),
      )
      .orderBy(desc(s.tasks.createdAt), desc(sql`${s.tasks}.rowid`), asc(s.messages.role))
      .limit(20)
      .all()
      .reverse();
    const result: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    let length = 0;
    for (let i = rows.length - 2; i >= 0; i -= 2) {
      const pair = rows.slice(i, i + 2);
      const size = pair.reduce((sum, message) => sum + message.content.length, 0);
      if (length + size > 32_000) break;
      if (pair[0]?.role === 'user' && pair[1]?.role === 'assistant') {
        result.unshift(...(pair as Array<{ role: 'user' | 'assistant'; content: string }>));
        length += size;
      }
    }
    return result;
  }
  async getRun(id: string) {
    return this.db.select().from(s.runs).where(eq(s.runs.id, id)).get() ?? null;
  }
  async claimNext(): Promise<StoredRun | null> {
    return this.db.transaction((tx) => {
      const run = tx
        .select()
        .from(s.runs)
        .where(eq(s.runs.status, 'queued'))
        .orderBy(asc(s.runs.createdAt), asc(s.runs.id))
        .get();
      if (!run) return null;
      const startedAt = new Date().toISOString();
      tx.update(s.runs)
        .set({ status: 'running', startedAt })
        .where(and(eq(s.runs.id, run.id), eq(s.runs.status, 'queued')))
        .run();
      return { ...run, status: 'running', startedAt };
    });
  }
  private append(runId: string, event: EventInput): RunEvent {
    const seq =
      (this.db
        .select({ value: max(s.events.seq) })
        .from(s.events)
        .where(eq(s.events.runId, runId))
        .get()?.value ?? 0) + 1;
    const data: RunEvent = {
      ...event,
      schemaVersion: 1,
      runId,
      seq,
      createdAt: new Date().toISOString(),
    };
    this.db.insert(s.events).values({ runId, seq, type: event.type, data }).run();
    return data;
  }
  async appendEvent(runId: string, event: EventInput) {
    return this.db.transaction(() => this.append(runId, event));
  }
  async events(runId: string, after: number, limit: number) {
    return this.db
      .select()
      .from(s.events)
      .where(and(eq(s.events.runId, runId), gt(s.events.seq, after)))
      .orderBy(asc(s.events.seq))
      .limit(limit)
      .all()
      .map((e) => e.data);
  }
  async lastSeq(runId: string) {
    return (
      this.db
        .select({ value: max(s.events.seq) })
        .from(s.events)
        .where(eq(s.events.runId, runId))
        .get()?.value ?? 0
    );
  }
  async finish(
    runId: string,
    status: Extract<RunStatus, 'succeeded' | 'failed' | 'cancelled'>,
    result: { output?: string; usage?: Usage; error?: { code: string; message: string } },
  ) {
    this.db.transaction((tx) => {
      const run = tx.select().from(s.runs).where(eq(s.runs.id, runId)).get();
      if (!run || isTerminal(run.status)) return;
      const usage = result.usage ?? run.usage;
      tx.update(s.runs)
        .set({
          status,
          output: result.output ?? null,
          usage,
          error: result.error ?? null,
          endedAt: new Date().toISOString(),
        })
        .where(eq(s.runs.id, runId))
        .run();
      if (status === 'succeeded') {
        const task = tx.select().from(s.tasks).where(eq(s.tasks.id, run.taskId)).get()!;
        tx.insert(s.messages)
          .values({
            id: crypto.randomUUID(),
            taskId: task.id,
            sessionId: task.sessionId,
            role: 'assistant',
            content: result.output ?? '',
          })
          .run();
        this.append(runId, { type: 'run.completed', payload: { taskId: run.taskId, usage } });
      } else if (status === 'failed')
        this.append(runId, {
          type: 'run.failed',
          payload: result.error ?? { code: 'RUN_FAILED', message: '执行失败' },
        });
      else this.append(runId, { type: 'run.cancelled', payload: {} });
    });
  }
  async recordTool(args: Parameters<PlatformStore['recordTool']>[0]) {
    this.db.insert(s.toolCalls).values(args).run();
  }
  async toolCalls(runId: string) {
    return this.db
      .select({
        callId: s.toolCalls.callId,
        toolId: s.toolCalls.toolId,
        status: s.toolCalls.status,
        summary: s.toolCalls.summary,
        durationMs: s.toolCalls.durationMs,
      })
      .from(s.toolCalls)
      .where(eq(s.toolCalls.runId, runId))
      .all();
  }
  async recoverInterrupted() {
    for (const r of this.db.select().from(s.runs).where(eq(s.runs.status, 'running')).all())
      await this.finish(r.id, 'failed', {
        error: { code: 'PROCESS_INTERRUPTED', message: '服务重启，执行已中断，请重新提交' },
      });
  }
  close() {
    this.client.close();
  }
}
