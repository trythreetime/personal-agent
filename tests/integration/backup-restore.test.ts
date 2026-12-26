import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/server/src/app.js';
import { emptyUsage, type AgentRuntime } from '../../packages/core/src/index.js';
import {
  LocalFactoryResetBackup,
  LocalBackupRecovery,
} from '../../packages/infrastructure/src/index.js';
import { treeVersion } from '../../packages/infrastructure/src/files/backup-files.js';
import {
  configurationDatabase,
  configurationRows,
  rejectConfigurationWrites,
} from '../fixtures/configuration.js';
import type { BackupRestorePreview } from '../../packages/contracts/src/index.js';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const action of cleanup.splice(0).reverse()) await action();
});
const runtime: AgentRuntime = {
  async execute(plan, tools) {
    const skill = plan.snapshot.skills[0],
      load = tools.find((tool) => tool.id === 'load_skill');
    const note = tools.find((tool) => tool.id === 'mcp_reference__read_note');
    return {
      output: JSON.stringify({
        name: plan.snapshot.worker.name,
        skill: skill && load ? await load.execute({ skillId: skill.id }) : null,
        note: note ? await note.execute({ noteId: 'platform-overview' }) : null,
      }),
      usage: emptyUsage(),
    };
  },
};
async function setup(agent = runtime) {
  const dir = await mkdtemp(join(tmpdir(), 'backup-restore-'));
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
async function worker(s: Setup, id: string) {
  await s.services.workers.save({
    id,
    name: id,
    role: '恢复验收',
    description: '恢复配置与历史',
    instructions: '原职责',
    modelId: 'local-demo',
    permissionPolicyId: 'analyst-readonly',
    status: 'active',
    skillIds: ['requirement-analysis'],
    mcpServerIds: ['reference'],
    expectedRevision: s.services.workers.list().revision,
  });
}
async function task(s: Setup, id = 'requirements-analyst', input = '查询示例资料') {
  const upload = await s.services.platform.upload(
    'restore.md',
    new TextEncoder().encode('附件 ' + id),
  );
  const created = await s.services.platform.createTask(
    { workerId: id, input, uploadId: upload.id },
    crypto.randomUUID(),
  );
  await expect
    .poll(async () => (await s.services.platform.task(created.id)).run.status)
    .toBe('succeeded');
  await writeFile(
    join(s.dir, 'workspaces', id, 'tasks', created.id, 'result.md'),
    '目录结果 ' + id,
  );
  return created;
}
async function archive(s: Setup) {
  const p = await s.services.factoryReset.preview();
  const { sessions, tasks, uploads } = p.current;
  const result = await s.services.app.inject({
    method: 'POST',
    url: '/api/system/factory-reset',
    payload: {
      confirmation: '恢复出厂设置',
      expectedRevisions: p.revisions,
      expectedStatistics: { sessions, tasks, uploads },
    },
  });
  expect(result.statusCode).toBe(200);
  return result.json().backupId as string;
}
async function prepared(s: Setup) {
  await worker(s, 'original-worker');
  const original = await task(s, 'original-worker');
  const source = await archive(s);
  await worker(s, 'current-worker');
  const current = await task(s, 'current-worker');
  return { source, original, current };
}
async function preview(s: Setup, id: string) {
  const response = await s.services.app.inject(`/api/system/backups/${id}/preview`);
  expect(response.statusCode).toBe(200);
  return response.json<BackupRestorePreview>();
}
function request(p: BackupRestorePreview) {
  const { sessions, tasks, uploads } = p.current;
  return {
    backupId: p.backup.id,
    backupVersion: p.backupVersion,
    confirmation: '恢复备份',
    expectedRevisions: p.revisions,
    expectedStatistics: { sessions, tasks, uploads },
  };
}
async function restore(s: Setup, p: BackupRestorePreview) {
  return s.services.app.inject({
    method: 'POST',
    url: '/api/system/restore-backup',
    payload: request(p),
  });
}

test('恢复配置、凭证、历史和文件，预先备份当前状态，原备份保留，立即与重启后均可使用', async () => {
  const s = await setup();
  await worker(s, 'original-worker');
  await worker(s, 'deleted-worker');
  await s.services.workers.remove('deleted-worker', s.services.workers.list().revision);
  const skill = s.services.skills.detail('requirement-analysis');
  await s.services.skills.save(
    {
      document: skill.document + '\n备份中的技能正文',
      resources: { 'references/restored.md': '备份资料' },
      workerIds: skill.workerIds,
      expectedRevision: skill.revision,
    },
    skill.id,
  );
  await s.services.mcp.save({
    name: '私有配置',
    config: {
      id: 'private',
      transport: 'streamable-http',
      url: 'https://mcp.invalid',
      enabled: false,
      allowedTools: [],
      timeoutMs: 1000,
    },
    workerIds: [],
    bearerToken: 'restore-fixture-secret',
    expectedRevision: s.services.mcp.list().revision,
  });
  const original = await task(s, 'original-worker'),
    snapshot = await s.services.platform.run(original.run.id);
  const source = await archive(s),
    version = await treeVersion(join(s.dir, 'backups', source));
  await worker(s, 'current-worker');
  const current = await task(s, 'current-worker');
  await writeFile(join(s.dir, '.env'), '环境不变');
  const list = await s.services.app.inject('/api/system/backups');
  expect(list.body).not.toMatch(/restore-fixture-secret|apiKeyRef|storageKey/);
  expect(list.json().items[0]).toMatchObject({
    id: source,
    available: true,
    counts: { workers: 2, tasks: 1, uploads: 1 },
  });
  const p = await preview(s, source);
  expect(p.backupVersion).toBe(version);
  const result = await restore(s, p);
  expect(result.statusCode, result.body).toBe(200);
  const safety = result.json().safetyBackupId;
  expect(safety).not.toBe(source);
  expect(await treeVersion(join(s.dir, 'backups', source))).toBe(version);
  expect(s.services.workers.list().revision).toBeGreaterThan(p.revisions.workers);
  expect(s.services.workers.list().items.map((worker) => worker.id)).toEqual([
    'requirements-analyst',
    'original-worker',
  ]);
  expect(await s.services.platform.run(original.run.id)).toEqual(snapshot);
  expect(s.services.skills.detail('requirement-analysis').document).toContain('备份中的技能正文');
  expect(s.services.skills.detail('requirement-analysis').resources).toEqual({
    'references/restored.md': '备份资料',
  });
  expect(
    configurationDatabase(s.dir, (db) =>
      db.prepare('SELECT deletedAt FROM digital_workers WHERE id=?').get('deleted-worker'),
    ),
  ).toEqual({ deletedAt: expect.any(String) });
  await expect(s.services.platform.task(current.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  const keys = await readdir(join(s.dir, 'uploads'));
  expect(await readFile(join(s.dir, 'uploads', keys[0]!), 'utf8')).toBe('附件 original-worker');
  expect(
    await readFile(
      join(s.dir, 'workspaces', 'original-worker', 'tasks', original.id, 'result.md'),
      'utf8',
    ),
  ).toBe('目录结果 original-worker');
  expect(await readFile(join(s.dir, '.env'), 'utf8')).toBe('环境不变');
  expect(
    configurationDatabase(s.dir, (db) =>
      db.prepare('SELECT value FROM mcp_credentials WHERE serverId=?').get('private'),
    ),
  ).toEqual({ value: 'restore-fixture-secret' });
  expect(configurationDatabase(s.dir, (db) => db.pragma('foreign_key_check'))).toEqual([]);
  expect(await readdir(join(s.dir, 'restore-staging'))).toEqual([]);
  await s.restart();
  expect(await s.services.platform.run(original.run.id)).toEqual(snapshot);
  const fresh = await task(s, 'original-worker');
  expect((await s.services.platform.task(fresh.id)).run.output).toContain('青禾');
  const back = await restore(s, await preview(s, safety));
  expect(back.statusCode, back.body).toBe(200);
  expect((await s.services.platform.task(current.id)).workerId).toBe('current-worker');
});

test('确认、Origin、旧修订、计数和备份变化检查均不覆盖当前数据', async () => {
  const s = await setup(),
    { source } = await prepared(s),
    p = await preview(s, source),
    before = configurationRows(s.dir);
  expect(
    (
      await s.services.app.inject({
        method: 'POST',
        url: '/api/system/restore-backup',
        payload: { ...request(p), confirmation: '确认' },
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await s.services.app.inject({
        method: 'POST',
        url: '/api/system/restore-backup',
        headers: { origin: 'https://untrusted.example' },
        payload: request(p),
      })
    ).statusCode,
  ).toBe(403);
  expect((await s.services.app.inject('/api/system/backups/not-an-id/preview')).statusCode).toBe(
    400,
  );
  expect(
    (
      await s.services.app.inject({
        method: 'POST',
        url: '/api/system/restore-backup',
        payload: { ...request(p), backupVersion: '0'.repeat(64) },
      })
    ).json().code,
  ).toBe('BACKUP_CHANGED');
  expect(configurationRows(s.dir)).toEqual(before);
  await worker(s, 'concurrent-worker');
  expect((await restore(s, p)).json().code).toBe('RESTORE_REVISION_CONFLICT');
  const newer = await preview(s, source);
  await s.services.platform.upload('new.md', new TextEncoder().encode('新文件'));
  expect((await restore(s, newer)).json().code).toBe('RESTORE_PREVIEW_CHANGED');
  expect(await readdir(join(s.dir, 'backups'))).toEqual([source]);
});

test.each(['database', 'uploads', 'symlink', 'unfinished'] as const)(
  '拒绝不完整或不安全备份：%s',
  async (kind) => {
    const s = await setup(),
      { source } = await prepared(s),
      path = join(s.dir, 'backups', source),
      before = configurationRows(s.dir);
    if (kind === 'database') await writeFile(join(path, 'platform.sqlite'), '损坏数据库');
    if (kind === 'uploads') await rm(join(path, 'uploads'), { recursive: true });
    if (kind === 'symlink') {
      await rm(join(path, 'uploads'), { recursive: true });
      await symlink(join(s.dir, 'uploads'), join(path, 'uploads'));
    }
    if (kind === 'unfinished') {
      const journal = JSON.parse(await readFile(join(path, 'reset-journal.json'), 'utf8'));
      await writeFile(
        join(path, 'reset-journal.json'),
        JSON.stringify({ ...journal, status: 'rolled-back' }),
      );
    }
    const list = await s.services.app.inject('/api/system/backups');
    expect(list.json().items[0].available).toBe(false);
    expect((await s.services.app.inject(`/api/system/backups/${source}/preview`)).statusCode).toBe(
      409,
    );
    expect(configurationRows(s.dir)).toEqual(before);
  },
);

test('SQL 失败回滚数据库与已安装文件，当前运行时和重启后保持原状态', async () => {
  const s = await setup(),
    { source, current } = await prepared(s),
    p = await preview(s, source),
    before = configurationRows(s.dir);
  const files = await treeVersion(join(s.dir, 'uploads')),
    workspaces = await treeVersion(join(s.dir, 'workspaces'));
  const allow = rejectConfigurationWrites(s.dir, 'worker_mcp_servers');
  try {
    const result = await restore(s, p);
    expect(result.statusCode).toBe(500);
    expect(result.json().code, result.body).toBe('BACKUP_RESTORE_FAILED');
  } finally {
    allow();
  }
  expect(configurationRows(s.dir)).toEqual(before);
  expect(await treeVersion(join(s.dir, 'uploads'))).toBe(files);
  expect(await treeVersion(join(s.dir, 'workspaces'))).toBe(workspaces);
  expect((await s.services.platform.task(current.id)).workerId).toBe('current-worker');
  expect(s.services.workers.list().items.some((worker) => worker.id === 'current-worker')).toBe(
    true,
  );
  expect(s.services.platform.isMaintaining()).toBe(false);
  await s.restart();
  expect(configurationRows(s.dir)).toEqual(before);
});

test('恢复前保护备份失败时不修改当前文件和数据库', async () => {
  const s = await setup(),
    { source } = await prepared(s),
    p = await preview(s, source),
    before = configurationRows(s.dir),
    files = await treeVersion(join(s.dir, 'uploads'));
  vi.spyOn(s.services.store, 'backup').mockRejectedValue(new Error('fixture backup failure'));
  expect((await restore(s, p)).statusCode).toBe(500);
  expect(configurationRows(s.dir)).toEqual(before);
  expect(await treeVersion(join(s.dir, 'uploads'))).toBe(files);
  expect(s.services.platform.isMaintaining()).toBe(false);
});

test.each([false, true])(
  '恢复中断后根据数据库提交标记恢复或完成：committed=%s',
  async (committed) => {
    const s = await setup(),
      { source, current, original } = await prepared(s);
    const old = configurationRows(s.dir);
    const archives = new LocalFactoryResetBackup(
      s.dir,
      join(s.dir, 'uploads'),
      join(s.dir, 'workspaces'),
      (path) => s.services.store.backup(path),
      () => s.services.store.lastResetId(),
    );
    const { loadConfiguration } = await import('../../packages/infrastructure/src/index.js');
    const { catalog } = await loadConfiguration(resolve('.'), { AGENT_DEMO_MODE: 'true' });
    const repository = new LocalBackupRecovery(s.dir, archives, s.services.store, catalog);
    const selected = await repository.open(source),
      p = await preview(s, source);
    const safety = await archives.prepare('backup');
    await selected.install(safety.id);
    if (committed) {
      const next = structuredClone(selected.state);
      for (const key of ['workers', 'skills', 'mcp'] as const)
        next[key].revision = Math.max(p.revisions[key], next[key].revision) + 1;
      for (const entry of next.mcp.entries) entry.configurationRevision = next.mcp.revision;
      await selected.commit(next, request(p), safety.id);
    }
    // Leave the journal prepared, as if the process exited before publication/cleanup.
    await selected.close();
    await s.restart();
    if (committed) {
      expect((await s.services.platform.task(original.id)).workerId).toBe('original-worker');
      await expect(s.services.platform.task(current.id)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    } else {
      expect(configurationRows(s.dir)).toEqual(old);
      expect((await s.services.platform.task(current.id)).workerId).toBe('current-worker');
    }
    const journal = JSON.parse(
      await readFile(join(s.dir, 'backups', safety.id, 'reset-journal.json'), 'utf8'),
    );
    expect(journal.status).toBe(committed ? 'completed' : 'rolled-back');
    expect(await readdir(join(s.dir, 'restore-staging'))).toEqual([]);
  },
);

test('恢复维护期间拒绝新任务和上传', async () => {
  const s = await setup(),
    { source } = await prepared(s),
    p = await preview(s, source);
  const prepare = LocalFactoryResetBackup.prototype.prepare;
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  const spy = vi
    .spyOn(LocalFactoryResetBackup.prototype, 'prepare')
    .mockImplementation(async function (this: LocalFactoryResetBackup, mode) {
      entered();
      await gate;
      return prepare.call(this, mode);
    });
  const pending = restore(s, p);
  await started;
  try {
    await expect(
      s.services.platform.upload('blocked.md', new TextEncoder().encode('阻止')),
    ).rejects.toMatchObject({ code: 'PLATFORM_MAINTENANCE' });
    await expect(
      s.services.platform.createTask(
        { workerId: 'requirements-analyst', input: '阻止' },
        crypto.randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'PLATFORM_MAINTENANCE' });
  } finally {
    release();
  }
  expect((await pending).statusCode).toBe(200);
  spy.mockRestore();
});

test('旧版本备份仅在暂存副本上迁移，源备份保持原样', async () => {
  const s = await setup(),
    { source, original } = await prepared(s),
    directory = join(s.dir, 'backups', source);
  configurationDatabase(directory, (db) => {
    db.exec('ALTER TABLE digital_workers DROP COLUMN deletedAt');
    db.exec('ALTER TABLE skill_catalog DROP COLUMN deletedAt');
    db.prepare('DELETE FROM _migrations WHERE id=?').run('0005');
  });
  const version = await treeVersion(directory),
    p = await preview(s, source);
  expect(p.backupVersion).toBe(version);
  const result = await restore(s, p);
  expect(result.statusCode, result.body).toBe(200);
  expect(await treeVersion(directory)).toBe(version);
  expect((await s.services.platform.task(original.id)).workerId).toBe('original-worker');
});

test('提交后整理失败进入维护状态，重启保留恢复后的数据并完成保护备份', async () => {
  const s = await setup(),
    { source, original } = await prepared(s),
    p = await preview(s, source);
  const prepare = LocalFactoryResetBackup.prototype.prepare;
  const spy = vi
    .spyOn(LocalFactoryResetBackup.prototype, 'prepare')
    .mockImplementation(async function (this: LocalFactoryResetBackup, mode) {
      const archive = await prepare.call(this, mode);
      return {
        ...archive,
        complete: async () => {
          throw new Error('fixture finalize failure');
        },
      };
    });
  const result = await restore(s, p);
  expect(result.statusCode).toBe(503);
  expect(result.json().code).toBe('RESET_RECOVERY_REQUIRED');
  expect(s.services.platform.isMaintaining()).toBe(true);
  spy.mockRestore();
  await s.restart();
  expect(s.services.platform.isMaintaining()).toBe(false);
  expect((await s.services.platform.task(original.id)).workerId).toBe('original-worker');
  const last = s.services.store.lastResetId()!;
  expect(
    JSON.parse(await readFile(join(s.dir, 'backups', last, 'reset-journal.json'), 'utf8')).status,
  ).toBe('completed');
});

test('活动和排队任务阻止恢复，不取消现有任务', async () => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  const s = await setup({
    async execute(...args) {
      if (args[0].input === 'hold') {
        entered();
        await gate;
      }
      return runtime.execute(...args);
    },
  });
  const { source } = await prepared(s);
  const active = await s.services.platform.createTask(
    { workerId: 'current-worker', input: 'hold' },
    crypto.randomUUID(),
  );
  await started;
  const queued = await s.services.platform.createTask(
    { workerId: 'requirements-analyst', input: 'queued' },
    crypto.randomUUID(),
  );
  try {
    const p = await preview(s, source);
    expect(p.canRestore).toBe(false);
    expect((await restore(s, p)).json().code).toBe('RESET_BUSY');
  } finally {
    release();
  }
  for (const created of [active, queued])
    await expect
      .poll(async () => (await s.services.platform.task(created.id)).run.status)
      .toBe('succeeded');
});

test('回滚遇到外部新文件时保留文件并停止写入，排除冲突后启动可还原当前状态', async () => {
  const s = await setup(),
    { source, current } = await prepared(s),
    p = await preview(s, source);
  const spy = vi.spyOn(s.services.store, 'restoreBackup').mockImplementation(async () => {
    await writeFile(join(s.dir, 'uploads', 'external.txt'), '不可覆盖');
    throw new Error('fixture database failure');
  });
  const result = await restore(s, p);
  expect(result.json().code).toBe('RESET_RECOVERY_REQUIRED');
  expect(s.services.platform.isMaintaining()).toBe(true);
  expect(await readFile(join(s.dir, 'uploads', 'external.txt'), 'utf8')).toBe('不可覆盖');
  spy.mockRestore();
  await rm(join(s.dir, 'uploads', 'external.txt'));
  await s.restart();
  expect((await s.services.platform.task(current.id)).workerId).toBe('current-worker');
});

test('数据库已提交但提交函数抛错时不回滚文件，进入维护并在重启后完成恢复', async () => {
  const s = await setup(),
    { source, original } = await prepared(s),
    p = await preview(s, source);
  const originalCommit = s.services.store.restoreBackup.bind(s.services.store);
  const spy = vi.spyOn(s.services.store, 'restoreBackup').mockImplementation(async (...args) => {
    await originalCommit(...args);
    throw new Error('fixture failure after commit');
  });
  const result = await restore(s, p);
  expect(result.statusCode).toBe(503);
  expect(result.json().code).toBe('RESET_RECOVERY_REQUIRED');
  expect(s.services.platform.isMaintaining()).toBe(true);
  spy.mockRestore();
  await s.restart();
  expect((await s.services.platform.task(original.id)).workerId).toBe('original-worker');
  const keys = await readdir(join(s.dir, 'uploads'));
  expect(await readFile(join(s.dir, 'uploads', keys[0]!), 'utf8')).toBe('附件 original-worker');
});

test('会话置顶、自定义标题和逻辑删除在备份恢复及重启后保留', async () => {
  const s = await setup();
  const pinned = await task(s);
  const deleted = await task(s);
  const { workerId } = pinned;
  await s.services.platform.updateSession(pinned.sessionId, {
    workerId,
    expectedRevision: 0,
    title: '保留标题',
    pinned: true,
  });
  await s.services.platform.deleteSession(deleted.sessionId, { workerId, expectedRevision: 0 });
  const source = await archive(s);
  expect((await s.services.store.listSessions(workerId, 10, 0)).total).toBe(0);
  expect((await restore(s, await preview(s, source))).statusCode).toBe(200);
  await s.restart();
  const list = await s.services.store.listSessions(workerId, 10, 0);
  expect(list.total).toBe(1);
  expect(list.items[0]).toMatchObject({ id: pinned.sessionId, title: '保留标题', pinned: true });
  expect((await s.services.platform.session(deleted.sessionId)).deleted).toBe(true);
  expect((await s.services.platform.task(deleted.id)).run.status).toBe('succeeded');
});
