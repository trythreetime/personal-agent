import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/server/src/app.js';
import { emptyUsage, type AgentRuntime } from '../../packages/core/src/index.js';
import {
  configurationDatabase,
  configurationRows,
  rejectConfigurationWrites,
} from '../fixtures/configuration.js';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
const skillId = 'removable-skill',
  workerId = 'removable-worker';
const document = `---\nname: ${skillId}\ndisplayName: 可删除技能\ndescription: 验证删除后的快照\n---\n\n原技能正文`;
const runtime: AgentRuntime = {
  async execute(plan, tools) {
    const load = tools.find((tool) => tool.id === 'load_skill')!,
      resource = tools.find((tool) => tool.id === 'read_skill_resource')!;
    if (plan.input === 'probe-deleted')
      return {
        output: JSON.stringify({
          load: await load.execute({ skillId }),
          resource: await resource.execute({ skillId, path: 'references/guide.md' }),
        }),
        usage: emptyUsage(),
      };
    const skills = [];
    for (const skill of plan.snapshot.skills)
      skills.push({
        body: await load.execute({ skillId: skill.id }),
        resource: Object.keys(skill.resources).length
          ? await resource.execute({ skillId: skill.id, path: Object.keys(skill.resources)[0] })
          : null,
      });
    const note = tools.find((tool) => tool.id === 'mcp_reference__read_note');
    return {
      output: JSON.stringify({
        worker: plan.snapshot.worker.name,
        skills,
        note: note ? await note.execute({ noteId: 'platform-overview' }) : null,
      }),
      usage: emptyUsage(),
    };
  },
};
async function setup(agent: AgentRuntime = runtime) {
  const dir = await mkdtemp(join(tmpdir(), 'resource-deletions-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const options = {
    root: resolve('.'),
    dataDir: dir,
    env: { AGENT_DEMO_MODE: 'true' },
    runtime: agent,
  };
  let services = await createApp(options);
  cleanup.push(() => services.app.close());
  await services.skills.save({
    document,
    resources: { 'references/guide.md': '原技能参考资料' },
    workerIds: [],
    expectedRevision: services.skills.list().revision,
  });
  await services.workers.save({
    id: workerId,
    name: '可删除数字人',
    role: '测试岗位',
    description: '验证历史会话',
    instructions: '使用绑定技能与资料',
    modelId: 'local-demo',
    permissionPolicyId: 'analyst-readonly',
    status: 'active',
    skillIds: [skillId],
    mcpServerIds: ['reference'],
    expectedRevision: services.workers.list().revision,
  });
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
async function remove(
  s: Setup,
  kind: 'workers' | 'skills',
  id = kind === 'workers' ? workerId : skillId,
  revision?: number,
) {
  return s.services.app.inject({
    method: 'DELETE',
    url: `/api/${kind}/${id}`,
    payload: {
      expectedRevision:
        revision ??
        (kind === 'workers'
          ? s.services.workers.list().revision
          : s.services.skills.list().revision),
    },
  });
}
async function task(s: Setup, input = '执行', id = workerId, uploadId?: string) {
  const task = await s.services.platform.createTask(
    { workerId: id, input, ...(uploadId ? { uploadId } : {}) },
    crypto.randomUUID(),
  );
  await expect
    .poll(async () => (await s.services.platform.task(task.id)).run.status)
    .toBe('succeeded');
  return task;
}

test('数字人删除解除绑定并保留历史、附件、只读摘要和 ID，重启后仍可查询', async () => {
  const s = await setup();
  const upload = await s.services.platform.upload('keep.md', new TextEncoder().encode('保留附件'));
  const created = await task(s, '执行', workerId, upload.id);
  const snapshot = await s.services.platform.run(created.run.id);
  const preview = (await s.services.app.inject(`/api/workers/${workerId}/deletion`)).json();
  expect(preview).toMatchObject({
    id: workerId,
    sessions: 1,
    tasks: 1,
    pendingTasks: 0,
    skillBindings: 1,
    mcpBindings: 1,
  });
  expect((await remove(s, 'workers', workerId, preview.revision)).statusCode).toBe(200);
  expect(s.services.workers.list().items.some((worker) => worker.id === workerId)).toBe(false);
  expect(s.services.skills.detail(skillId).workerIds).not.toContain(workerId);
  expect(s.services.mcp.list().items[0]!.workerIds).not.toContain(workerId);
  const archived = await s.services.app.inject(`/api/workers/${workerId}`);
  expect(archived.json()).toMatchObject({
    id: workerId,
    name: '可删除数字人',
    archived: true,
    ready: false,
    status: 'disabled',
  });
  expect(archived.body).not.toMatch(/apiKeyRef|instructions|storageKey/);
  expect((await s.services.app.inject(`/api/workers/${workerId}/config`)).statusCode).toBe(404);
  expect((await s.services.store.listSessions(workerId, 10, 0)).items).toHaveLength(1);
  expect(await s.services.platform.run(created.run.id)).toEqual(snapshot);
  expect(
    configurationDatabase(s.dir, (db) =>
      db.prepare('SELECT deletedAt FROM digital_workers WHERE id=?').get(workerId),
    ),
  ).toEqual({ deletedAt: expect.any(String) });
  const files = await readdir(join(s.dir, 'uploads'));
  expect(await readFile(join(s.dir, 'uploads', files[0]!), 'utf8')).toBe('保留附件');
  await expect(task(s)).rejects.toMatchObject({ code: 'WORKER_DELETED' });
  const detail = s.services.workers.detail('requirements-analyst');
  const { revision, ...base } = detail;
  expect(
    (
      await s.services.app.inject({
        method: 'POST',
        url: '/api/workers',
        payload: { ...base, id: workerId, expectedRevision: revision },
      })
    ).json().code,
  ).toBe('WORKER_ID_RETIRED');
  await s.restart();
  expect((await s.services.app.inject(`/api/workers/${workerId}`)).json().archived).toBe(true);
  expect(await s.services.platform.run(created.run.id)).toEqual(snapshot);
});

test('技能删除解除绑定、保留技能原文/资源和历史快照，新任务不能读取已删除技能', async () => {
  const s = await setup();
  const created = await task(s);
  const snapshot = await s.services.platform.run(created.run.id);
  const preview = (await s.services.app.inject(`/api/skills/${skillId}/deletion`)).json();
  expect(preview).toMatchObject({
    workers: [{ id: workerId, name: '可删除数字人' }],
    resourceCount: 1,
  });
  expect((await remove(s, 'skills', skillId, preview.revision)).statusCode).toBe(200);
  expect(s.services.workers.detail(workerId).skillIds).not.toContain(skillId);
  expect(s.services.workers.list().items.find((worker) => worker.id === workerId)!.tools).toContain(
    'mcp_reference__read_note',
  );
  expect((await s.services.app.inject(`/api/skills/${skillId}`)).statusCode).toBe(404);
  expect(
    configurationDatabase(s.dir, (db) =>
      db.prepare('SELECT deletedAt,document FROM skill_catalog WHERE id=?').get(skillId),
    ),
  ).toEqual({ deletedAt: expect.any(String), document });
  expect(
    configurationDatabase(s.dir, (db) =>
      db.prepare('SELECT content FROM skill_resources WHERE skillId=?').get(skillId),
    ),
  ).toEqual({ content: '原技能参考资料' });
  expect(await s.services.platform.run(created.run.id)).toEqual(snapshot);
  const fresh = await task(s, 'probe-deleted');
  const output = (await s.services.platform.task(fresh.id)).run.output!;
  expect(output).toContain('SKILL_NOT_AUTHORIZED');
  expect(output).toContain('RESOURCE_FORBIDDEN');
  expect(
    (
      await s.services.app.inject({
        method: 'POST',
        url: '/api/skills',
        payload: {
          document,
          resources: {},
          workerIds: [],
          expectedRevision: s.services.skills.list().revision,
        },
      })
    ).json().code,
  ).toBe('SKILL_ID_RETIRED');
  await s.restart();
  expect(s.services.skills.list().items.some((skill) => skill.id === skillId)).toBe(false);
  expect(await s.services.platform.run(created.run.id)).toEqual(snapshot);
});

test('活动和排队任务在删除数字人与技能后继续执行原快照，历史身份不改变', async () => {
  let enter!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
      enter = resolve;
    }),
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  const s = await setup({
    async execute(...args) {
      if (args[0].input === 'active') {
        enter();
        await gate;
      }
      return runtime.execute(...args);
    },
  });
  const active = await s.services.platform.createTask(
    { workerId, input: 'active' },
    crypto.randomUUID(),
  );
  await started;
  const queued = await s.services.platform.createTask(
    { workerId, input: 'queued' },
    crypto.randomUUID(),
  );
  try {
    expect((await s.services.workers.deletionPreview(workerId)).pendingTasks).toBe(2);
    expect((await remove(s, 'workers')).statusCode).toBe(200);
    expect((await remove(s, 'skills')).statusCode).toBe(200);
  } finally {
    release();
  }
  for (const created of [active, queued]) {
    await expect
      .poll(async () => (await s.services.platform.task(created.id)).run.status)
      .toBe('succeeded');
    const output = (await s.services.platform.task(created.id)).run.output!;
    expect(output).toContain('可删除数字人');
    expect(output).toContain('原技能正文');
    expect(output).toContain('原技能参考资料');
    expect(output).toContain('青禾');
  }
  await s.restart();
  expect((await s.services.store.listSessions(workerId, 10, 0)).total).toBe(2);
});

test.each(['workers', 'skills'] as const)(
  '%s 删除校验、修订冲突、重复请求和跨站请求不会误删',
  async (kind) => {
    const s = await setup(),
      id = kind === 'workers' ? workerId : skillId;
    const revision =
      kind === 'workers' ? s.services.workers.list().revision : s.services.skills.list().revision;
    const before = configurationRows(s.dir);
    expect((await remove(s, kind, id, -1)).statusCode).toBe(400);
    expect((await remove(s, kind, id, revision + 1)).statusCode).toBe(409);
    expect((await remove(s, kind, 'unknown', revision)).statusCode).toBe(404);
    const cross = await s.services.app.inject({
      method: 'DELETE',
      url: `/api/${kind}/${id}`,
      headers: { origin: 'https://untrusted.example' },
      payload: { expectedRevision: revision },
    });
    expect(cross.statusCode).toBe(403);
    expect(configurationRows(s.dir)).toEqual(before);
    const replies = await Promise.all([
      remove(s, kind, id, revision),
      remove(s, kind, id, revision),
    ]);
    expect(replies.map((reply) => reply.statusCode).sort()).toEqual([200, 409]);
  },
);

test.each(['workers', 'skills'] as const)(
  '%s 删除事务失败时，删除标记、绑定、目录和历史整体回滚',
  async (kind) => {
    const s = await setup();
    await task(s);
    const before = configurationRows(s.dir),
      workers = s.services.workers.list(),
      skills = s.services.skills.list(),
      mcp = s.services.mcp.list();
    const allow = rejectConfigurationWrites(s.dir, 'worker_mcp_servers');
    try {
      expect((await remove(s, kind)).statusCode).toBe(500);
    } finally {
      allow();
    }
    expect(configurationRows(s.dir)).toEqual(before);
    expect(s.services.workers.list()).toEqual(workers);
    expect(s.services.skills.list()).toEqual(skills);
    expect(s.services.mcp.list()).toEqual(mcp);
    await s.restart();
    expect(s.services.workers.list()).toEqual(workers);
    expect(s.services.skills.list()).toEqual(skills);
  },
);

test('删除与在途任务提交竞争时数据库拒绝删除后插入，幂等重放仍返回原任务', async () => {
  const s = await setup();
  const old = await task(s);
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  const original = s.services.store.createTask.bind(s.services.store);
  vi.spyOn(s.services.store, 'createTask').mockImplementation(async (args) => {
    entered();
    await gate;
    return original(args);
  });
  const result = s.services.platform
    .createTask({ workerId, input: '在途请求' }, crypto.randomUUID())
    .then(
      () => null,
      (error) => error,
    );
  await started;
  expect((await remove(s, 'workers')).statusCode).toBe(200);
  release();
  expect(await result).toMatchObject({ code: 'WORKER_DELETED' });
  expect((await s.services.store.listTasks(10, 0, workerId)).total).toBe(1);
  expect((await s.services.platform.task(old.id)).run.output).toContain('原技能正文');
  const persisted = await s.services.platform.task(old.id);
  const replay = await s.services.platform.createTask(
    { workerId, input: '执行' },
    persisted.requestKey,
  );
  expect(replay.id).toBe(old.id);
});

test('删除全部内置目录后重启不重新导入；恢复出厂设置仍能显式恢复预设', async () => {
  const s = await setup();
  await remove(s, 'workers');
  await remove(s, 'skills');
  expect((await remove(s, 'workers', 'requirements-analyst')).statusCode).toBe(200);
  expect((await remove(s, 'skills', 'requirement-analysis')).statusCode).toBe(200);
  await s.restart();
  expect(s.services.workers.list().items).toEqual([]);
  expect(s.services.skills.list().items).toEqual([]);
  const preview = await s.services.factoryReset.preview();
  const { sessions, tasks, uploads } = preview.current;
  const reset = await s.services.app.inject({
    method: 'POST',
    url: '/api/system/factory-reset',
    payload: {
      confirmation: '恢复出厂设置',
      expectedRevisions: preview.revisions,
      expectedStatistics: { sessions, tasks, uploads },
    },
  });
  expect(reset.statusCode).toBe(200);
  expect(s.services.workers.list().items.map((worker) => worker.id)).toEqual([
    'requirements-analyst',
  ]);
  expect(s.services.skills.list().items.map((skill) => skill.id)).toEqual(['requirement-analysis']);
});
