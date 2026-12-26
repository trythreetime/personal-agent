import { afterEach, expect, test } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { createApp } from '../../apps/server/src/app.js';
import { SqlitePlatformStore, loadConfiguration } from '../../packages/infrastructure/src/index.js';
import {
  emptyUsage,
  type AgentRuntime,
  type ExecutionPlan,
} from '../../packages/core/src/index.js';
import { FixtureRuntime, BlockingRuntime } from '../fixtures/runtime.js';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function setup(runtime: AgentRuntime = new FixtureRuntime()) {
  const dataDir = await mkdtemp(join(tmpdir(), 'conversation-test-'));
  cleanup.push(() => rm(dataDir, { recursive: true, force: true }));
  const services = await createApp({
    root: resolve('.'),
    dataDir,
    env: { AGENT_DEMO_MODE: 'true' },
    runtime,
  });
  cleanup.push(() => services.app.close());
  return services;
}
async function wait(s: Awaited<ReturnType<typeof setup>>, id: string) {
  await expect.poll(async () => (await s.platform.task(id)).run.status).toBe('succeeded');
  return s.platform.task(id);
}
test('同一数字人内新建文字会话、连续追问并传递真实历史', async () => {
  const seen: ExecutionPlan[] = [];
  const fixture = new FixtureRuntime();
  const s = await setup({
    async execute(...args) {
      seen.push(args[0]);
      return fixture.execute(...args);
    },
  });
  const a = await s.platform.createTask(
    { workerId: 'requirements-analyst', input: '我的项目叫星河' },
    crypto.randomUUID(),
  );
  await wait(s, a.id);
  const b = await s.platform.createTask(
    { workerId: a.workerId, sessionId: a.sessionId, input: '刚才项目叫什么？' },
    crypto.randomUUID(),
  );
  await wait(s, b.id);
  expect(b.sessionId).toBe(a.sessionId);
  expect(b.upload).toBeNull();
  expect(seen[1].history).toHaveLength(2);
  expect(seen[1].history[0]).toEqual({ role: 'user', content: '我的项目叫星河' });
  expect(seen[1].history[1].role).toBe('assistant');
  const sessions = (await s.app.inject(`/api/sessions?workerId=${a.workerId}`)).json();
  expect(sessions.items).toHaveLength(1);
  expect(sessions.items[0]).toMatchObject({
    id: a.sessionId,
    title: '我的项目叫星河',
    taskCount: 2,
  });
  const turns = (
    await s.app.inject(`/api/tasks?workerId=${a.workerId}&sessionId=${a.sessionId}`)
  ).json();
  expect(turns.total).toBe(2);
  expect(JSON.stringify(sessions)).not.toMatch(/snapshot|apiKeyRef|storageKey/);
});
test('追问复用本会话文档，其他会话不能复用且历史互不混入', async () => {
  const seen: ExecutionPlan[] = [];
  const fixture = new FixtureRuntime();
  const s = await setup({
    async execute(...args) {
      seen.push(args[0]);
      return fixture.execute(...args);
    },
  });
  const upload = await s.platform.upload('私有需求.md', Buffer.from('只有这个会话可读取的需求'));
  const a = await s.platform.createTask(
    { workerId: 'requirements-analyst', input: '分析文档', uploadId: upload.id },
    crypto.randomUUID(),
  );
  await wait(s, a.id);
  const b = await s.platform.createTask(
    { workerId: a.workerId, input: '补充验收标准', sessionId: a.sessionId },
    crypto.randomUUID(),
  );
  expect((await wait(s, b.id)).upload?.id).toBe(upload.id);
  expect((await s.store.toolCalls(b.run.id)).map((t) => t.toolId)).toContain('read_file');
  const c = await s.platform.createTask(
    { workerId: a.workerId, input: '新会话，不带附件' },
    crypto.randomUUID(),
  );
  await wait(s, c.id);
  expect(seen[2].history).toEqual([]);
  expect(c.upload).toBeNull();
  await expect(
    s.platform.createTask(
      { workerId: a.workerId, input: '越权复用', uploadId: upload.id, sessionId: c.sessionId },
      crypto.randomUUID(),
    ),
  ).rejects.toMatchObject({ code: 'UPLOAD_ALREADY_BOUND' });
});
test('同一会话回复期间拒绝并发消息，其他会话可以排队', async () => {
  const s = await setup(new BlockingRuntime());
  const a = await s.platform.createTask(
    { workerId: 'requirements-analyst', input: '第一条' },
    crypto.randomUUID(),
  );
  await expect(
    s.platform.createTask(
      { workerId: a.workerId, input: '并发消息', sessionId: a.sessionId },
      crypto.randomUUID(),
    ),
  ).rejects.toMatchObject({ code: 'SESSION_BUSY' });
  const b = await s.platform.createTask(
    { workerId: a.workerId, input: '另一个会话' },
    crypto.randomUUID(),
  );
  expect(b.sessionId).not.toBe(a.sessionId);
  await s.platform.cancel(a.run.id);
  await s.platform.cancel(b.run.id);
});
test('会话绑定的数字人不可被提交参数覆盖', async () => {
  const s = await setup();
  const a = await s.platform.createTask(
    { workerId: 'requirements-analyst', input: '原会话' },
    crypto.randomUUID(),
  );
  await wait(s, a.id);
  const run = await s.platform.run(a.run.id);
  const other = { ...run.snapshot.worker, id: 'other-worker' };
  const { catalog } = await loadConfiguration(resolve('.'), { AGENT_DEMO_MODE: 'true' });
  await s.store.importCatalog({ ...catalog, workers: [...catalog.workers, other] });
  await expect(
    s.store.createTask({
      id: crypto.randomUUID(),
      sessionId: a.sessionId,
      runId: crypto.randomUUID(),
      requestKey: crypto.randomUUID(),
      requestDigest: 'fixture',
      input: { workerId: other.id, sessionId: a.sessionId, input: '越权追问' },
      snapshot: { ...run.snapshot, worker: other },
    }),
  ).rejects.toMatchObject({ code: 'SESSION_NOT_AUTHORIZED' });
  expect((await s.app.inject('/api/sessions?workerId=other-worker')).json().items).toEqual([]);
});
test('旧版数据库升级后保留原会话、附件、消息与运行记录', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'migration-test-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'old.sqlite');
  const require = createRequire(
    new URL('../../packages/infrastructure/package.json', import.meta.url),
  );
  const Database = require('better-sqlite3');
  const old = new Database(path);
  const source = await readFile('packages/infrastructure/migrations/0001_initial.sql', 'utf8');
  old.exec(source);
  old.exec('CREATE TABLE _migrations(id TEXT PRIMARY KEY, hash TEXT NOT NULL)');
  old
    .prepare('INSERT INTO _migrations VALUES (?,?)')
    .run('0001', createHash('sha256').update(source).digest('hex'));
  const { catalog } = await loadConfiguration(resolve('.'), { AGENT_DEMO_MODE: 'true' });
  const worker = catalog.workers[0];
  const snapshot = {
    worker,
    model: catalog.models.at(-1)!,
    skills: catalog.skills,
    policy: catalog.policies[0],
  };
  const id = crypto.randomUUID(),
    sid = crypto.randomUUID(),
    uid = crypto.randomUUID(),
    rid = crypto.randomUUID(),
    now = new Date().toISOString();
  old.prepare('INSERT INTO digital_workers VALUES (?,?)').run(worker.id, JSON.stringify(worker));
  old.prepare('INSERT INTO sessions VALUES (?,?,?)').run(sid, worker.id, now);
  old
    .prepare('INSERT INTO uploads VALUES (?,?,?,?,?,?,?)')
    .run(uid, 'old.md', 10, 'fixture-key', 'fixture-hash', null, now);
  old
    .prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, sid, worker.id, worker.name, uid, '旧版消息', 'old-request', 'fixture', now);
  old
    .prepare('INSERT INTO agent_runs VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(
      rid,
      id,
      1,
      'succeeded',
      JSON.stringify(snapshot),
      '旧版回复',
      JSON.stringify(emptyUsage()),
      null,
      now,
      now,
      now,
    );
  old.prepare('UPDATE uploads SET taskId=? WHERE id=?').run(id, uid);
  old
    .prepare('INSERT INTO messages VALUES (?,?,?,?,?)')
    .run(crypto.randomUUID(), sid, id, 'user', '旧版消息');
  old
    .prepare('INSERT INTO messages VALUES (?,?,?,?,?)')
    .run(crypto.randomUUID(), sid, id, 'assistant', '旧版回复');
  old.close();
  const store = new SqlitePlatformStore(path);
  cleanup.push(async () => store.close());
  expect((await store.getTask(id))?.upload?.id).toBe(uid);
  expect((await store.getTask(id))?.run.output).toBe('旧版回复');
  expect((await store.getSession(sid))?.title).toBe('旧版消息');
  expect(await store.sessionHistory(sid, 'not-current')).toHaveLength(2);
  const next = await store.createTask({
    id: crypto.randomUUID(),
    sessionId: sid,
    runId: crypto.randomUUID(),
    requestKey: crypto.randomUUID(),
    requestDigest: 'next',
    input: { workerId: worker.id, sessionId: sid, input: '升级后追问' },
    snapshot,
  });
  expect(next.upload?.id).toBe(uid);
});

const workerId = 'requirements-analyst';
test('会话标题、置顶和搜索按数字人隔离，空标题、错误归属和旧表单均被拒绝', async () => {
  const s = await setup();
  const first = await s.platform.createTask(
    { workerId, input: '第一条原始消息' },
    crypto.randomUUID(),
  );
  await wait(s, first.id);
  const second = await s.platform.createTask(
    { workerId, input: '第二条消息' },
    crypto.randomUUID(),
  );
  await wait(s, second.id);
  const url = '/api/sessions/' + first.sessionId;
  const patch = (fields: Record<string, unknown>) =>
    s.app.inject({ method: 'PATCH', url, payload: { workerId, expectedRevision: 0, ...fields } });
  for (const title of [' ', 'a'.repeat(81), '标题\n换行'])
    expect((await patch({ title })).statusCode).toBe(400);
  expect((await patch({ deleted: true })).statusCode).toBe(400);
  expect((await patch({ workerId: 'somebody-else', pinned: true })).statusCode).toBe(403);
  const saved = await patch({ title: '  RoadMap_100%  ', pinned: true });
  expect(saved.statusCode).toBe(200);
  expect(saved.json()).toMatchObject({
    revision: 1,
    title: 'RoadMap_100%',
    pinned: true,
    deleted: false,
  });
  expect((await patch({ pinned: false })).statusCode).toBe(409);
  expect((await s.store.listSessions(workerId, 1, 0)).items[0].id).toBe(first.sessionId);
  expect((await s.store.listSessions(workerId, 1, 1)).items[0].id).toBe(second.sessionId);
  const query = async (q: string, owner = workerId) =>
    (await s.app.inject('/api/sessions?' + new URLSearchParams({ workerId: owner, q }))).json();
  expect((await query('roadMAP')).items).toEqual([saved.json()]);
  expect((await query('%')).total).toBe(1);
  expect((await query('第一条')).total).toBe(0);
  expect((await query('road', 'other-worker')).total).toBe(0);
  expect((await s.platform.task(first.id)).input).toBe('第一条原始消息');
  expect((await patch({ pinned: false, expectedRevision: 1 })).json()).toMatchObject({
    title: 'RoadMap_100%',
    pinned: false,
  });
  expect((await s.store.listSessions(workerId, 1, 0)).items[0].id).toBe(second.sessionId);
});

test('删除会话保留原执行和幂等重放，旧确认、追加和更改元数据被拒绝', async () => {
  const s = await setup();
  const key = crypto.randomUUID();
  const upload = await s.platform.upload('保留.md', Buffer.from('历史文档'));
  const input = { workerId, input: '不丢失内容', uploadId: upload.id };
  const first = await s.platform.createTask(input, key);
  await wait(s, first.id);
  const { sessionId } = first;
  const next = await s.platform.createTask(
    { workerId, sessionId, input: '再问' },
    crypto.randomUUID(),
  );
  await wait(s, next.id);
  const remove = (expectedRevision: number) =>
    s.app.inject({
      method: 'DELETE',
      url: '/api/sessions/' + sessionId,
      payload: { workerId, expectedRevision },
    });
  expect((await remove(0)).statusCode).toBe(409);
  expect((await remove(1)).json()).toMatchObject({ deleted: true, taskCount: 2, revision: 2 });
  expect((await s.store.listSessions(workerId, 20, 0)).total).toBe(0);
  expect((await s.platform.session(sessionId)).deleted).toBe(true);
  expect((await s.platform.createTask(input, key)).id).toBe(first.id);
  await expect(
    s.platform.createTask({ workerId, sessionId, input: '继续' }, crypto.randomUUID()),
  ).rejects.toMatchObject({ code: 'SESSION_DELETED' });
  await expect(
    s.platform.updateSession(sessionId, { workerId, pinned: true, expectedRevision: 2 }),
  ).rejects.toMatchObject({ code: 'SESSION_DELETED' });
  const history = (await s.app.inject('/api/tasks?sessionId=' + sessionId)).json();
  expect(history.total).toBe(2);
  expect(history.items[1]).toMatchObject({
    readOnly: true,
    id: first.id,
    upload: { id: upload.id },
    run: { status: 'succeeded' },
  });
  expect(history.items[1].run.output).toContain('历史文档');
});

test('运行及排队中的会话不能删除，维护期不允许写入或重试', async () => {
  const s = await setup(new BlockingRuntime());
  const a = await s.platform.createTask({ workerId, input: '处理中' }, crypto.randomUUID());
  const b = await s.platform.createTask({ workerId, input: '排队' }, crypto.randomUUID());
  for (const task of [a, b])
    await expect(
      s.platform.deleteSession(task.sessionId, { workerId, expectedRevision: 0 }),
    ).rejects.toMatchObject({ code: 'SESSION_BUSY' });
  await s.platform.cancel(b.run.id);
  await s.platform.cancel(a.run.id);
  const idle = await setup();
  await idle.platform.withMaintenance(async () => {
    await expect(
      idle.platform.updateSession(a.sessionId, { workerId, expectedRevision: 0, pinned: true }),
    ).rejects.toMatchObject({ code: 'PLATFORM_MAINTENANCE' });
    await expect(idle.platform.retryTask(a.id, crypto.randomUUID())).rejects.toMatchObject({
      code: 'PLATFORM_MAINTENANCE',
    });
  });
});

test('任务按文件、输入、回复、数字人、状态和起止时间联合过滤，深链接按会话定位且不泄漏快照', async () => {
  const s = await setup();
  const upload = await s.platform.upload('Report%_2026.md', Buffer.from('只有输出包含的内容'));
  const first = await s.platform.createTask(
    { workerId, input: '请求A', uploadId: upload.id },
    crypto.randomUUID(),
  );
  await wait(s, first.id);
  const second = await s.platform.createTask(
    { workerId, sessionId: first.sessionId, input: '请求B' },
    crypto.randomUUID(),
  );
  await wait(s, second.id);
  const other = await s.platform.createTask({ workerId, input: '其他' }, crypto.randomUUID());
  await wait(s, other.id);
  const tasks = async (params: Record<string, string>) =>
    s.app.inject('/api/tasks?' + new URLSearchParams(params));
  const result = await tasks({
    workerId,
    status: 'succeeded',
    q: 'report%_',
    from: first.createdAt,
    to: other.createdAt,
    limit: '1',
    offset: '1',
  });
  expect(result.json()).toMatchObject({ total: 2, items: [{ id: first.id, readOnly: false }] });
  expect(result.body).not.toMatch(/storageKey|requestDigest|snapshot|apiKeyRef/);
  expect((await tasks({ q: '只有输出' })).json().total).toBe(2);
  expect((await tasks({ q: '请求a' })).json().total).toBe(1);
  expect((await tasks({ q: '%' })).json().total).toBe(2);
  expect((await tasks({ status: 'failed' })).json().total).toBe(0);
  expect((await tasks({ workerId: 'other-worker' })).json().total).toBe(0);
  expect((await tasks({ from: second.createdAt, to: first.createdAt })).statusCode).toBe(400);
  expect((await tasks({ status: 'bad' })).statusCode).toBe(400);
  const focus = { focusTaskId: first.id, limit: '1' };
  expect((await tasks(focus)).statusCode).toBe(400);
  expect((await tasks({ ...focus, sessionId: other.sessionId })).statusCode).toBe(404);
  expect((await tasks({ ...focus, sessionId: first.sessionId })).json()).toMatchObject({
    offset: 1,
    total: 2,
    items: [{ id: first.id }],
  });
  expect((await s.app.inject('/api/task-workers')).json().items).toEqual([
    { id: workerId, name: first.workerName },
  ]);
});

test('失败重试按原消息与附件创建独立任务，使用当前配置，重复请求只提交一次', async () => {
  let fail = true;
  const fixture = new FixtureRuntime();
  const s = await setup({
    async execute(...args) {
      if (fail) throw new Error('模拟供应商失败');
      return fixture.execute(...args);
    },
  });
  const submit = async (sessionId?: string, uploadId?: string) => {
    const item = await s.platform.createTask(
      { workerId, input: '原始输入', sessionId, uploadId },
      crypto.randomUUID(),
    );
    await expect
      .poll(async () => (await s.platform.task(item.id)).run.status)
      .toBe(fail ? 'failed' : 'succeeded');
    return item;
  };
  const original = await submit();
  const upload = await s.platform.upload('分析.md', Buffer.from('原附件'));
  const withFile = await submit(original.sessionId, upload.id);
  fail = false;
  const newFile = await s.platform.upload('更新.md', Buffer.from('新附件'));
  const success = await submit(original.sessionId, newFile.id);
  const retry = (id: string, key = crypto.randomUUID(), payload?: Record<string, string>) =>
    s.app.inject({
      method: 'POST',
      url: '/api/tasks/' + id + '/retry',
      headers: { 'Idempotency-Key': key },
      payload,
    });
  expect((await retry(success.id)).statusCode).toBe(409);
  expect((await retry(original.id, crypto.randomUUID(), { input: '替换原要求' })).statusCode).toBe(
    400,
  );
  const worker = s.workers.detail(workerId);
  const { revision, ...data } = worker;
  await s.workers.save({ ...data, name: '重试时的数字人', expectedRevision: revision }, workerId);
  const key = crypto.randomUUID();
  const response = await retry(original.id, key);
  expect(response.statusCode).toBe(202);
  const created = response.json();
  expect(created).toMatchObject({
    sessionId: original.sessionId,
    input: original.input,
    upload: null,
    workerName: '重试时的数字人',
  });
  expect(created.id).not.toBe(original.id);
  expect((await retry(original.id, key)).json().id).toBe(created.id);
  expect((await retry(withFile.id, key)).statusCode).toBe(409);
  await wait(s, created.id);
  const again = (await retry(withFile.id)).json();
  expect(again.upload.id).toBe(upload.id);
  expect((await wait(s, again.id)).run.output).toContain('原附件');
  expect((await s.platform.task(original.id)).run.status).toBe('failed');
  const session = await s.platform.session(original.sessionId);
  expect(session.taskCount).toBe(5);
  await s.platform.deleteSession(session.id, { workerId, expectedRevision: session.revision });
  expect((await retry(original.id)).statusCode).toBe(409);
});
