import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/server/src/app.js';
import { emptyUsage, type AgentRuntime } from '../../packages/core/src/index.js';
import {
  initialManagementState,
  loadConfiguration,
  LocalFactoryResetBackup,
  LocalFileStore,
} from '../../packages/infrastructure/src/index.js';
import {
  configurationDatabase,
  configurationRows,
  rejectConfigurationWrites,
} from '../fixtures/configuration.js';
import type { FactoryResetMode, FactoryResetPreview } from '../../packages/contracts/src/index.js';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
const runtime: AgentRuntime = {
  async execute(plan, tools) {
    const skill = tools.find((tool) => tool.id === 'load_skill');
    if (skill && plan.snapshot.skills[0])
      await skill.execute({ skillId: plan.snapshot.skills[0].id });
    const note = tools.find((tool) => tool.id === 'mcp_reference__read_note');
    return {
      output: note
        ? JSON.stringify(await note.execute({ noteId: 'platform-overview' }))
        : plan.snapshot.worker.name,
      usage: emptyUsage(),
    };
  },
};
async function setup(agent: AgentRuntime = runtime) {
  const dir = await mkdtemp(join(tmpdir(), 'factory-reset-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const options = {
    root: resolve('.'),
    dataDir: dir,
    env: { AGENT_DEMO_MODE: 'true' },
    runtime: agent,
  };
  let services = await createApp(options);
  cleanup.push(() => services.app.close());
  return {
    dir,
    options,
    get services() {
      return services;
    },
    async restart() {
      await services.app.close();
      services = await createApp(options);
    },
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;
async function preview(s: Setup) {
  return (await s.services.app.inject('/api/system/reset-preview')).json<FactoryResetPreview>();
}
function request(value: FactoryResetPreview) {
  const { sessions, tasks, uploads } = value.current;
  return {
    confirmation: '恢复出厂设置' as const,
    expectedRevisions: value.revisions,
    expectedStatistics: { sessions, tasks, uploads },
  };
}
async function reset(s: Setup, value?: FactoryResetPreview, mode: FactoryResetMode = 'backup') {
  return s.services.app.inject({
    method: 'POST',
    url: '/api/system/factory-reset',
    payload: { ...request(value ?? (await preview(s))), mode },
  });
}
async function task(
  s: Setup,
  workerId = 'requirements-analyst',
  input = '查询资料',
  uploadId?: string,
) {
  const created = await s.services.platform.createTask(
    { workerId, input, ...(uploadId ? { uploadId } : {}) },
    crypto.randomUUID(),
  );
  await expect
    .poll(async () => (await s.services.platform.task(created.id)).run.status)
    .toBe('succeeded');
  return created;
}
async function seeded(s: Setup) {
  const revision = s.services.workers.list().revision;
  await s.services.workers.save({
    id: 'custom-worker',
    name: '自定义数字人',
    role: '测试岗位',
    description: '测试职责',
    instructions: '原始自定义职责',
    modelId: 'local-demo',
    permissionPolicyId: 'analyst-readonly',
    status: 'active',
    skillIds: ['requirement-analysis'],
    mcpServerIds: ['reference'],
    expectedRevision: revision,
  });
  const upload = await s.services.platform.upload(
    'test.md',
    new TextEncoder().encode('# 原始附件'),
  );
  const created = await task(s, 'custom-worker', '分析附件', upload.id);
  const workspace = join(s.dir, 'workspaces', 'custom-worker', 'tasks', created.id);
  await writeFile(join(workspace, 'result.md'), '工作目录结果');
  for (const name of ['management-settings.json', 'skill-settings.json', 'mcp-settings.json'])
    await writeFile(join(s.dir, name), '旧配置 ' + name);
  await writeFile(join(s.dir, '.env'), '保留的环境配置');
  await s.services.mcp.save({
    name: '自定义私有服务',
    config: {
      id: 'private',
      transport: 'streamable-http',
      url: 'https://mcp.invalid',
      enabled: false,
      allowedTools: [],
      timeoutMs: 1000,
    },
    workerIds: [],
    bearerToken: 'fixture-only-secret',
    expectedRevision: s.services.mcp.list().revision,
  });
  const skill = s.services.skills.detail('requirement-analysis');
  await s.services.skills.save(
    {
      document: skill.document + '\n用户修改的技能正文',
      resources: { 'references/custom.md': '自定义资料' },
      workerIds: skill.workerIds,
      expectedRevision: skill.revision,
    },
    skill.id,
  );
  return { upload, created, workspace };
}

test('全部重置通过同一事务恢复预设并清空业务数据，文件归入备份，立即可用且重启不复活旧配置', async () => {
  const s = await setup();
  const old = await seeded(s);
  const before = await preview(s);
  expect(before.current).toMatchObject({
    workers: 2,
    mcp: 2,
    sessions: 1,
    tasks: 1,
    uploads: 1,
    pendingRuns: 0,
  });
  expect(JSON.stringify(before)).not.toMatch(/fixture-only-secret|apiKeyRef|envRefs|storageKey/);
  const response = await reset(s, before);
  expect(response.statusCode).toBe(200);
  const id = response.json().backupId;
  expect(id).toMatch(/^factory-reset-/);
  const backup = join(s.dir, 'backups', id);
  expect((await stat(backup)).mode & 0o777).toBe(0o700);
  expect((await stat(join(backup, 'platform.sqlite'))).mode & 0o777).toBe(0o600);
  expect(await s.services.store.resetStatistics()).toEqual({
    sessions: 0,
    tasks: 0,
    uploads: 0,
    pendingRuns: 0,
  });
  for (const table of ['messages', 'agent_runs', 'tool_calls', 'run_events', 'mcp_credentials'])
    expect(
      configurationDatabase(s.dir, (db) =>
        db.prepare(`SELECT count(*) AS count FROM ${table}`).get(),
      ),
    ).toEqual({ count: 0 });
  expect(configurationDatabase(s.dir, (db) => db.pragma('foreign_key_check'))).toEqual([]);
  expect(s.services.workers.list().items.map((worker) => worker.id)).toEqual([
    'requirements-analyst',
  ]);
  expect(s.services.mcp.list().items.map((entry) => entry.config.id)).toEqual(['reference']);
  expect(s.services.skills.detail('requirement-analysis').document).not.toContain('用户修改');
  expect((await preview(s)).revisions.workers).toBeGreaterThan(before.revisions.workers);
  expect(await readdir(join(s.dir, 'uploads'))).toEqual([]);
  expect(await readdir(join(s.dir, 'workspaces'))).toEqual([]);
  // The database upload ID differs from its storage key; check the archived file content directly.
  const uploaded = await readdir(join(backup, 'uploads'));
  expect(await readFile(join(backup, 'uploads', uploaded[0]!), 'utf8')).toBe('# 原始附件');
  expect(
    await readFile(
      join(backup, 'workspaces', 'custom-worker', 'tasks', old.created.id, 'result.md'),
      'utf8',
    ),
  ).toBe('工作目录结果');
  expect(await readFile(join(backup, 'legacy', 'management-settings.json'), 'utf8')).toBe(
    '旧配置 management-settings.json',
  );
  expect(await readFile(join(s.dir, '.env'), 'utf8')).toBe('保留的环境配置');
  await expect(stat(join(s.dir, 'management-settings.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
  await s.restart();
  expect((await s.services.store.resetStatistics()).tasks).toBe(0);
  const fresh = await task(s);
  expect((await s.services.platform.task(fresh.id)).run.output).toContain('青禾');
  await expect(s.services.platform.task(old.created.id)).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

test('缺少精确确认、来源不受信任、旧配置修订或数据计数变化均不创建备份或重置', async () => {
  const s = await setup();
  const before = await preview(s);
  const rows = configurationRows(s.dir);
  const invalid = await s.services.app.inject({
    method: 'POST',
    url: '/api/system/factory-reset',
    payload: { ...request(before), confirmation: '确认' },
  });
  expect(invalid.statusCode).toBe(400);
  const invalidMode = await s.services.app.inject({
    method: 'POST',
    url: '/api/system/factory-reset',
    payload: { ...request(before), mode: 'unknown' },
  });
  expect(invalidMode.statusCode).toBe(400);
  const cross = await s.services.app.inject({
    method: 'POST',
    url: '/api/system/factory-reset',
    headers: { origin: 'https://untrusted.example' },
    payload: request(before),
  });
  expect(cross.statusCode).toBe(403);
  expect(configurationRows(s.dir)).toEqual(rows);
  const skill = s.services.skills.detail('requirement-analysis');
  await s.services.skills.save(
    {
      document: skill.document + '\n修订',
      resources: skill.resources,
      workerIds: skill.workerIds,
      expectedRevision: skill.revision,
    },
    skill.id,
  );
  expect((await reset(s, before)).json().code).toBe('RESET_REVISION_CONFLICT');
  const stale = await preview(s);
  await s.services.platform.upload('new.md', new TextEncoder().encode('新文件'));
  expect((await reset(s, stale)).json().code).toBe('RESET_PREVIEW_CHANGED');
  await expect(stat(join(s.dir, 'backups'))).rejects.toMatchObject({ code: 'ENOENT' });
});

test.each(['backup', 'direct'] as const)(
  '%s 模式活动和排队任务阻止重置，拒绝期间任务正常完成',
  async (mode) => {
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const s = await setup({
      async execute(...args) {
        if (args[0].input === 'active') {
          entered();
          await gate;
        }
        return runtime.execute(...args);
      },
    });
    const active = await s.services.platform.createTask(
      { workerId: 'requirements-analyst', input: 'active' },
      crypto.randomUUID(),
    );
    await started;
    const queued = await s.services.platform.createTask(
      { workerId: 'requirements-analyst', input: 'queued' },
      crypto.randomUUID(),
    );
    try {
      const state = await preview(s);
      expect(state.canReset).toBe(false);
      expect(state.current.pendingRuns).toBe(2);
      expect((await reset(s, state, mode)).json().code).toBe('RESET_BUSY');
    } finally {
      release();
    }
    for (const item of [active, queued])
      await expect
        .poll(async () => (await s.services.platform.task(item.id)).run.status)
        .toBe('succeeded');
  },
);

test.each(['backup', 'direct'] as const)(
  '%s 模式 SQL 中段失败恢复文件及旧配置/历史，原运行时仍可使用',
  async (mode) => {
    const s = await setup();
    const old = await seeded(s);
    const rows = configurationRows(s.dir),
      stats = await s.services.store.resetStatistics();
    const allow = rejectConfigurationWrites(s.dir, 'worker_mcp_servers');
    try {
      const result = await reset(s, undefined, mode);
      expect(result.statusCode).toBe(500);
      expect(result.json().code).toBe('MANAGEMENT_SETTINGS_SAVE_FAILED');
    } finally {
      allow();
    }
    expect(configurationRows(s.dir)).toEqual(rows);
    expect(await s.services.store.resetStatistics()).toEqual(stats);
    if (mode === 'direct') {
      expect(await readdir(join(s.dir, 'reset-pending'))).toEqual([]);
      await expect(stat(join(s.dir, 'backups'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(await readFile(join(old.workspace, 'result.md'), 'utf8')).toBe('工作目录结果');
    expect(await readFile(join(s.dir, 'mcp-settings.json'), 'utf8')).toBe(
      '旧配置 mcp-settings.json',
    );
    await task(s, 'custom-worker');
    await s.restart();
    expect(s.services.workers.list().items).toHaveLength(2);
  },
);

test('备份失败不会删除数据；维护期间新任务和上传被拒绝', async () => {
  const s = await setup();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(LocalFactoryResetBackup.prototype, 'prepare').mockImplementation(async () => {
    entered();
    await gate;
    throw new Error('fixture backup failure');
  });
  const before = configurationRows(s.dir);
  const promise = reset(s);
  await started;
  try {
    await expect(
      s.services.platform.createTask(
        { workerId: 'requirements-analyst', input: '不能提交' },
        crypto.randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'PLATFORM_MAINTENANCE' });
    await expect(
      s.services.platform.upload('new.md', new TextEncoder().encode('不能上传')),
    ).rejects.toMatchObject({ code: 'PLATFORM_MAINTENANCE' });
  } finally {
    release();
  }
  expect((await promise).statusCode).toBe(500);
  expect(configurationRows(s.dir)).toEqual(before);
  expect(s.services.platform.isMaintaining()).toBe(false);
});

test.each([
  ['backup', false],
  ['backup', true],
  ['direct', false],
  ['direct', true],
] as const)(
  '%s 文件暂存后进程中断：根据数据库提交标记恢复或完成，committed=%s',
  async (mode, committed) => {
    const s = await setup();
    await seeded(s);
    const archive = new LocalFactoryResetBackup(
      s.dir,
      join(s.dir, 'uploads'),
      join(s.dir, 'workspaces'),
      (path) => s.services.store.backup(path),
      () => s.services.store.lastResetId(),
    );
    const prepared = await archive.prepare(mode);
    const journalPath = join(
      s.dir,
      mode === 'backup' ? 'backups' : 'reset-pending',
      prepared.id,
      'reset-journal.json',
    );
    if (mode === 'backup') {
      // Pre-upgrade journals did not contain retainBackup.
      const journal = JSON.parse(await readFile(journalPath, 'utf8'));
      delete journal.retainBackup;
      await writeFile(journalPath, JSON.stringify(journal));
    } else {
      await expect(
        stat(join(s.dir, 'reset-pending', prepared.id, 'platform.sqlite')),
      ).rejects.toMatchObject({ code: 'ENOENT' });
    }
    if (committed) {
      const loaded = await loadConfiguration(resolve('.'), { AGENT_DEMO_MODE: 'true' });
      const settings = s.services.store.managementSettings(loaded.catalog);
      const previous = (await settings.load())!;
      const next = initialManagementState(loaded);
      next.workers.revision = previous.workers.revision + 1;
      next.skills.revision = previous.skills.revision + 1;
      next.mcp.revision = previous.mcp.revision + 1;
      const { sessions, tasks, uploads } = await s.services.store.resetStatistics();
      await settings.save(
        next,
        {
          workers: previous.workers.revision,
          skills: previous.skills.revision,
          mcp: previous.mcp.revision,
        },
        { factoryResetId: prepared.id, expectedStatistics: { sessions, tasks, uploads } },
      );
    }
    await s.restart();
    if (mode === 'backup') {
      const journal = JSON.parse(await readFile(journalPath, 'utf8'));
      expect(journal.status).toBe(committed ? 'completed' : 'rolled-back');
    } else {
      expect(await readdir(join(s.dir, 'reset-pending'))).toEqual([]);
      await expect(stat(join(s.dir, 'backups'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect((await s.services.store.resetStatistics()).tasks).toBe(committed ? 0 : 1);
    expect((await readdir(join(s.dir, 'uploads'))).length).toBe(committed ? 0 : 1);
    expect(s.services.workers.list().items).toHaveLength(committed ? 1 : 2);
  },
);

test('拒绝符号链接数据目录，备份不跟随到外部目录', async () => {
  const s = await setup();
  const outside = await mkdtemp(join(tmpdir(), 'reset-outside-'));
  cleanup.push(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'keep.txt'), '外部数据');
  await symlink(outside, join(s.dir, 'uploads'));
  const before = configurationRows(s.dir);
  expect((await reset(s)).json().code).toBe('RESET_BACKUP_FAILED');
  expect(configurationRows(s.dir)).toEqual(before);
  expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('外部数据');
});

test('并发重置只提交一次，旧确认不能重复清空新数据', async () => {
  const s = await setup();
  const state = await preview(s);
  const replies = await Promise.all([reset(s, state), reset(s, state)]);
  expect(replies.map((reply) => reply.statusCode).sort()).toEqual([200, 409]);
  expect(
    (await readdir(join(s.dir, 'backups'))).filter((name) => name.startsWith('factory-reset-')),
  ).toHaveLength(1);
});

test('尚未保存完成的上传阻止重置，不丢失在途文件', async () => {
  const s = await setup();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = LocalFileStore.prototype.save;
  const spy = vi.spyOn(LocalFileStore.prototype, 'save').mockImplementation(async function (
    this: LocalFileStore,
    data,
  ) {
    entered();
    await gate;
    return original.call(this, data);
  });
  const upload = s.services.platform.upload('pending.md', new TextEncoder().encode('在途附件'));
  await started;
  try {
    expect((await reset(s)).json().code).toBe('RESET_BUSY');
  } finally {
    release();
  }
  await upload;
  spy.mockRestore();
  expect((await s.services.store.resetStatistics()).uploads).toBe(1);
});

test('提交后备份状态整理失败不回滚新数据库，阻止写入直到重启完成恢复', async () => {
  const s = await setup();
  await seeded(s);
  const prepare = LocalFactoryResetBackup.prototype.prepare;
  const spy = vi
    .spyOn(LocalFactoryResetBackup.prototype, 'prepare')
    .mockImplementation(async function (this: LocalFactoryResetBackup) {
      const backup = await prepare.call(this);
      return {
        ...backup,
        complete: async () => {
          throw new Error('fixture finalize failure');
        },
      };
    });
  const result = await reset(s);
  expect(result.statusCode).toBe(503);
  expect(result.json().code).toBe('RESET_RECOVERY_REQUIRED');
  expect(s.services.platform.isMaintaining()).toBe(true);
  expect((await s.services.store.resetStatistics()).tasks).toBe(0);
  await expect(
    s.services.platform.createTask(
      { workerId: 'requirements-analyst', input: '不允许写入' },
      crypto.randomUUID(),
    ),
  ).rejects.toMatchObject({ code: 'PLATFORM_MAINTENANCE' });
  spy.mockRestore();
  await s.restart();
  expect(s.services.platform.isMaintaining()).toBe(false);
  expect((await s.services.store.resetStatistics()).tasks).toBe(0);
  const id = s.services.store.lastResetId()!;
  expect(
    JSON.parse(await readFile(join(s.dir, 'backups', id, 'reset-journal.json'), 'utf8')).status,
  ).toBe('completed');
});

test('回滚遇到新文件时不覆盖它，保留维护状态并允许下次启动续接恢复', async () => {
  const s = await setup();
  const old = await seeded(s);
  const prepare = LocalFactoryResetBackup.prototype.prepare;
  const spy = vi
    .spyOn(LocalFactoryResetBackup.prototype, 'prepare')
    .mockImplementation(async function (this: LocalFactoryResetBackup) {
      const backup = await prepare.call(this);
      await writeFile(join(s.dir, 'uploads', 'outside-change.txt'), '不能覆盖');
      return backup;
    });
  const allow = rejectConfigurationWrites(s.dir, 'worker_mcp_servers');
  try {
    expect((await reset(s)).json().code).toBe('RESET_RECOVERY_REQUIRED');
  } finally {
    allow();
    spy.mockRestore();
  }
  expect(s.services.platform.isMaintaining()).toBe(true);
  expect((await s.services.store.resetStatistics()).tasks).toBe(1);
  expect(await readFile(join(s.dir, 'uploads', 'outside-change.txt'), 'utf8')).toBe('不能覆盖');
  await rm(join(s.dir, 'uploads', 'outside-change.txt'));
  await s.restart();
  expect(await readFile(join(old.workspace, 'result.md'), 'utf8')).toBe('工作目录结果');
  expect(await readdir(join(s.dir, 'uploads'))).toHaveLength(1);
});

test('直接重置不调用数据库备份，清除旧数据和暂存，保留已有备份，重启后可重新使用', async () => {
  const s = await setup();
  // A pre-existing completed backup remains byte-for-byte intact.
  const previous = (await reset(s)).json().backupId as string;
  const priorDatabase = await readFile(join(s.dir, 'backups', previous, 'platform.sqlite'));
  const old = await seeded(s);
  const backup = vi
    .spyOn(s.services.store, 'backup')
    .mockRejectedValue(new Error('must not back up'));
  const result = await reset(s, undefined, 'direct');
  expect(result.statusCode).toBe(200);
  expect(result.json()).toEqual({ mode: 'direct', backupId: null });
  expect(backup).not.toHaveBeenCalled();
  expect(await readdir(join(s.dir, 'backups'))).toEqual([previous]);
  expect(await readFile(join(s.dir, 'backups', previous, 'platform.sqlite'))).toEqual(
    priorDatabase,
  );
  expect(await readdir(join(s.dir, 'reset-pending'))).toEqual([]);
  expect(await readdir(join(s.dir, 'uploads'))).toEqual([]);
  expect(await readdir(join(s.dir, 'workspaces'))).toEqual([]);
  expect(await s.services.store.resetStatistics()).toEqual({
    sessions: 0,
    tasks: 0,
    uploads: 0,
    pendingRuns: 0,
  });
  for (const name of ['management-settings.json', 'skill-settings.json', 'mcp-settings.json'])
    await expect(stat(join(s.dir, name))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(s.dir, '.env'), 'utf8')).toBe('保留的环境配置');
  expect(
    configurationDatabase(s.dir, (db) =>
      db.prepare('SELECT count(*) AS count FROM mcp_credentials').get(),
    ),
  ).toEqual({ count: 0 });
  await s.restart();
  expect(s.services.workers.list().items.map((worker) => worker.id)).toEqual([
    'requirements-analyst',
  ]);
  expect(s.services.skills.detail('requirement-analysis').document).not.toContain('用户修改');
  await expect(s.services.platform.task(old.created.id)).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
  const fresh = await task(s);
  expect((await s.services.platform.task(fresh.id)).run.output).toContain('青禾');
});

test('直接重置清理中断保留日志与维护状态，重启继续清除暂存，不恢复旧数据', async () => {
  const s = await setup();
  await seeded(s);
  const prepare = LocalFactoryResetBackup.prototype.prepare;
  const spy = vi
    .spyOn(LocalFactoryResetBackup.prototype, 'prepare')
    .mockImplementation(async function (this: LocalFactoryResetBackup, mode) {
      const staged = await prepare.call(this, mode);
      return {
        ...staged,
        complete: async () => {
          const path = join(s.dir, 'reset-pending', staged.id);
          const journalPath = join(path, 'reset-journal.json');
          const journal = JSON.parse(await readFile(journalPath, 'utf8'));
          await writeFile(journalPath, JSON.stringify({ ...journal, status: 'completed' }));
          await rm(join(path, 'uploads'), { recursive: true });
          throw new Error('fixture interrupted cleanup');
        },
      };
    });
  const result = await reset(s, undefined, 'direct');
  expect(result.statusCode).toBe(503);
  expect(result.json().code).toBe('RESET_RECOVERY_REQUIRED');
  expect(s.services.platform.isMaintaining()).toBe(true);
  expect((await s.services.store.resetStatistics()).tasks).toBe(0);
  expect(await readdir(join(s.dir, 'reset-pending'))).toHaveLength(1);
  spy.mockRestore();
  await s.restart();
  expect(s.services.platform.isMaintaining()).toBe(false);
  expect(await readdir(join(s.dir, 'reset-pending'))).toEqual([]);
  expect((await s.services.store.resetStatistics()).tasks).toBe(0);
  await expect(stat(join(s.dir, 'backups'))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('直接重置拒绝指向外部的暂存目录，保护数据库和外部文件', async () => {
  const s = await setup();
  const outside = await mkdtemp(join(tmpdir(), 'reset-staging-outside-'));
  cleanup.push(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'keep.txt'), '外部数据');
  await symlink(outside, join(s.dir, 'reset-pending'));
  const before = configurationRows(s.dir);
  expect((await reset(s, undefined, 'direct')).json().code).toBe('RESET_BACKUP_FAILED');
  expect(configurationRows(s.dir)).toEqual(before);
  expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('外部数据');
});

test('直接重置在日志写入前中断，启动移除空暂存和临时日志而不影响工作数据', async () => {
  const s = await setup();
  await seeded(s);
  const before = configurationRows(s.dir);
  const id = 'factory-reset-2026-11-30T00-00-00-000Z-' + crypto.randomUUID();
  const directory = join(s.dir, 'reset-pending', id);
  await mkdir(join(directory, 'legacy'), { recursive: true });
  await writeFile(join(directory, 'reset-journal.json.' + crypto.randomUUID() + '.tmp'), '{');
  await s.restart();
  expect(await readdir(join(s.dir, 'reset-pending'))).toEqual([]);
  expect(configurationRows(s.dir)).toEqual(before);
  expect((await s.services.store.resetStatistics()).tasks).toBe(1);
});
