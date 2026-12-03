import { afterEach, expect, test } from 'vitest';
import { cp, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/server/src/app.js';
import { emptyUsage, type AgentRuntime } from '../../packages/core/src/index.js';
import type { ManagedPermissionPolicy } from '../../packages/contracts/src/index.js';
import { configurationDatabase } from '../fixtures/configuration.js';

const route = '/api/permission-policies';
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const action of cleanup.splice(0).reverse()) await action();
});
const runtime: AgentRuntime = {
  async execute(plan, tools) {
    return {
      output: JSON.stringify({ policy: plan.snapshot.policy, tools: tools.map((tool) => tool.id) }),
      usage: emptyUsage(),
    };
  },
};
async function setup(agent = runtime, root = resolve('.')) {
  const dir = await mkdtemp(join(tmpdir(), 'permission-settings-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const options = { root, dataDir: dir, env: { AGENT_DEMO_MODE: 'true' }, runtime: agent };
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
const builtInId = 'analyst-readonly';
const draft = (patch: Partial<ManagedPermissionPolicy> = {}): ManagedPermissionPolicy => ({
  id: 'custom-policy',
  name: '自定义只读策略',
  allowedToolIds: [],
  readTaskFile: false,
  readSkillResources: false,
  ...patch,
});
function save(
  s: Setup,
  policy = draft(),
  update = false,
  expectedRevision = s.services.permissions.list().revision,
) {
  return s.services.app.inject({
    method: update ? 'PUT' : 'POST',
    url: route + (update ? '/' + policy.id : ''),
    payload: { ...policy, expectedRevision },
  });
}
function remove(s: Setup, id: string, view = s.services.permissions.detail(id)) {
  return s.services.app.inject({
    method: 'DELETE',
    url: route + '/' + id,
    payload: { expectedRevision: view.revision, expectedWorkerRevision: view.workerRevision },
  });
}
const defaultWorker = 'requirements-analyst';
async function bind(s: Setup, permissionPolicyId: string, keepSkills = true) {
  const { revision, ...worker } = s.services.workers.detail(defaultWorker);
  return s.services.workers.save(
    {
      ...worker,
      permissionPolicyId,
      skillIds: keepSkills ? worker.skillIds : [],
      expectedRevision: revision,
    },
    defaultWorker,
  );
}
async function submit(s: Setup, input: string, withFile = false) {
  const upload = withFile
    ? await s.services.platform.upload('policy-fixture.md', Buffer.from('仅授权时读取'))
    : undefined;
  return s.services.platform.createTask(
    { workerId: defaultWorker, input, ...(upload ? { uploadId: upload.id } : {}) },
    crypto.randomUUID(),
  );
}
async function finished(s: Setup, taskId: string) {
  await expect
    .poll(async () => (await s.services.platform.task(taskId)).run.status)
    .toBe('succeeded');
  const run = (await s.services.platform.task(taskId)).run;
  return s.services.platform.run(run.id);
}
async function backup(s: Setup) {
  const preview = await s.services.factoryReset.preview();
  const { sessions, tasks, uploads } = preview.current;
  const result = await s.services.factoryReset.execute({
    mode: 'backup',
    confirmation: '恢复出厂设置',
    expectedRevisions: preview.revisions,
    expectedStatistics: { sessions, tasks, uploads },
  });
  return result.backupId!;
}
async function restore(s: Setup, backupId: string) {
  const preview = await s.services.backupRestore.preview(backupId);
  const { sessions, tasks, uploads } = preview.current;
  return s.services.app.inject({
    method: 'POST',
    url: '/api/system/restore-backup',
    payload: {
      backupId,
      backupVersion: preview.backupVersion,
      confirmation: '恢复备份',
      expectedRevisions: preview.revisions,
      expectedStatistics: { sessions, tasks, uploads },
    },
  });
}

test('策略 API 保护内置策略、严格限制工具，并列出受影响的数字人与技能', async () => {
  const s = await setup();
  const builtIn = s.services.permissions.detail(builtInId);
  expect(builtIn).toMatchObject({
    name: '需求分析只读',
    builtIn: true,
    workers: [{ id: defaultWorker }],
    allowedToolIds: ['load_skill', 'read_skill_resource', 'read_file'],
  });
  expect((await save(s, draft({ id: builtInId }), true)).json().code).toBe('POLICY_BUILT_IN');
  expect((await remove(s, builtInId)).json().code).toBe('POLICY_BUILT_IN');
  expect((await save(s, draft({ readTaskFile: true }))).statusCode).toBe(400);
  expect((await save(s, draft({ allowedToolIds: ['load_skill', 'load_skill'] }))).statusCode).toBe(
    400,
  );
  const invalid = await s.services.app.inject({
    method: 'POST',
    url: route,
    payload: {
      ...draft(),
      allowedToolIds: ['mcp_reference__read_note'],
      expectedRevision: builtIn.revision,
    },
  });
  expect(invalid.statusCode).toBe(400);
  expect(s.services.permissions.list().revision).toBe(builtIn.revision);

  const copy = draft({
    allowedToolIds: builtIn.allowedToolIds,
    readTaskFile: true,
    readSkillResources: true,
  });
  expect((await save(s, copy)).statusCode).toBe(201);
  const stale = s.services.permissions.detail(copy.id);
  await bind(s, copy.id);
  expect((await remove(s, copy.id, stale)).json().code).toBe('POLICY_REVISION_CONFLICT');
  expect((await remove(s, copy.id)).json().code).toBe('POLICY_IN_USE');
  const before = s.services.permissions.list();
  const blocked = await save(
    s,
    { ...copy, allowedToolIds: ['load_skill', 'read_file'], readSkillResources: false },
    true,
  );
  expect(blocked.statusCode).toBe(409);
  expect(blocked.json()).toMatchObject({
    code: 'POLICY_BINDING_CONFLICT',
    message: expect.stringContaining('需求分析师'),
  });
  expect(blocked.json().message).toContain('技能「');
  expect(s.services.permissions.list()).toEqual(before);
  await bind(s, builtInId);
  expect((await remove(s, copy.id)).statusCode).toBe(200);
  expect((await save(s, copy)).json().code).toBe('POLICY_ID_RETIRED');
  await s.restart();
  expect((await s.services.app.inject(route + '/' + copy.id)).statusCode).toBe(404);
});

test('策略变更保留活动和排队快照，新增工具由数字人显式保存后应用', async () => {
  let enter!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const s = await setup({
    async execute(plan, tools) {
      if (plan.input === 'active') {
        enter();
        await gate;
      }
      const reader = tools.find((tool) => tool.id === 'read_file');
      return {
        output: JSON.stringify({
          tools: tools.map((tool) => tool.id),
          instructions: plan.instructions,
          content: reader ? await reader.execute({ fileId: plan.fileId }) : null,
        }),
        usage: emptyUsage(),
      };
    },
  });
  const policy = draft();
  expect((await save(s, policy)).statusCode).toBe(201);
  await bind(s, policy.id, false);
  const active = await submit(s, 'active', true);
  try {
    await started;
    const queued = await submit(s, 'queued', true);
    const { revision, ...worker } = s.services.workers.detail(defaultWorker);
    const updated = {
      ...policy,
      allowedToolIds: ['read_file'] as ['read_file'],
      readTaskFile: true,
    };
    expect((await save(s, updated, true)).statusCode).toBe(200);
    await expect(
      s.services.workers.save({ ...worker, expectedRevision: revision }, worker.id),
    ).rejects.toMatchObject({ code: 'WORKER_REVISION_CONFLICT' });
    const withoutGrant = await submit(s, 'new-policy-old-tool-binding', true);
    await bind(s, policy.id, false);
    const withGrant = await submit(s, 'new-policy-new-tool-binding', true);
    release();

    for (const task of [active, queued, withoutGrant]) {
      const run = await finished(s, task.id);
      const output = JSON.parse(run.output!);
      expect(run.snapshot.policy.readTaskFile).toBe(task.id === withoutGrant.id);
      expect(output.tools).toEqual(['mcp_reference__read_note']);
      expect(output.instructions).not.toContain('policy-fixture.md');
      expect(output.content).toBeNull();
    }
    const run = await finished(s, withGrant.id);
    expect(run.snapshot.policy.readTaskFile).toBe(true);
    expect(JSON.parse(run.output!).content).toMatchObject({ content: '仅授权时读取' });
    expect((await s.services.store.toolCalls(run.id)).map((call) => call.toolId)).toEqual([
      'read_file',
    ]);
  } finally {
    release();
  }
});

test('策略事务回滚和并发请求保留一致的数据库及有效目录', async () => {
  const s = await setup();
  const before = s.services.permissions.list();
  const rules = s.services.workers.options();
  configurationDatabase(s.dir, (db) =>
    db.exec(
      "CREATE TRIGGER fail_policy BEFORE UPDATE ON configuration_state BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END;",
    ),
  );
  try {
    const result = await save(s);
    expect(result.statusCode).toBe(500);
    expect(result.json().code).toBe('POLICY_SETTINGS_SAVE_FAILED');
    expect(s.services.permissions.list()).toEqual(before);
    expect(s.services.workers.options()).toEqual(rules);
    expect(s.services.store.permissionSettings().load()).toMatchObject({
      revision: before.revision,
      entries: [{ id: builtInId }],
    });
  } finally {
    configurationDatabase(s.dir, (db) => db.exec('DROP TRIGGER fail_policy'));
  }
  const responses = await Promise.all([
    save(s, draft(), false, before.revision),
    save(s, draft({ id: 'other-policy' }), false, before.revision),
  ]);
  expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409]);
  const current = s.services.permissions.list();
  expect(current.items).toHaveLength(2);
  expect(current.workerRevision).toBe(before.workerRevision + 1);
  await s.restart();
  expect(s.services.permissions.list()).toEqual(current);
});

test('升级 0008 种子、重置与恢复保留当前策略和历史，恢复拒绝退役策略绑定', async () => {
  const root = await mkdtemp(join(tmpdir(), 'permission-root-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const project = resolve('.');
  await Promise.all([
    cp(join(project, 'config'), join(root, 'config'), { recursive: true }),
    cp(join(project, 'resources'), join(root, 'resources'), { recursive: true }),
    symlink(join(project, 'mcp-servers'), join(root, 'mcp-servers'), 'dir'),
  ]);
  const s = await setup(runtime, root);
  const old = await finished(s, (await submit(s, '升级前任务')).id);
  await s.services.app.close();
  configurationDatabase(s.dir, (db) =>
    db.exec(
      "ALTER TABLE permission_policies DROP COLUMN managed; DROP TABLE permission_settings; DELETE FROM _migrations WHERE id='0009';",
    ),
  );
  await s.restart();
  expect(s.services.permissions.detail(builtInId).workers).toMatchObject([{ id: defaultWorker }]);
  expect((await s.services.platform.run(old.id)).snapshot).toEqual(old.snapshot);
  const beforeCustom = await backup(s);
  const policy = draft();
  expect((await save(s, policy)).statusCode).toBe(201);
  await bind(s, policy.id, false);
  const archivedTask = await finished(s, (await submit(s, '自定义策略任务')).id);
  const customBackup = await backup(s);
  const edited = { ...policy, name: '备份后策略名称' };
  expect((await save(s, edited, true)).statusCode).toBe(200);
  expect((await restore(s, customBackup)).statusCode).toBe(200);
  expect(s.services.workers.detail(defaultWorker).permissionPolicyId).toBe(policy.id);
  expect(s.services.permissions.detail(policy.id).name).toBe(edited.name);
  expect((await s.services.platform.run(archivedTask.id)).snapshot).toEqual(archivedTask.snapshot);
  expect((await restore(s, beforeCustom)).statusCode).toBe(200);
  expect(s.services.permissions.detail(policy.id).name).toBe(edited.name);
  expect((await remove(s, policy.id)).statusCode).toBe(200);
  const blocked = await restore(s, customBackup);
  expect(blocked.statusCode).toBe(409);
  expect(blocked.json().code).toBe('POLICY_WORKSPACE_INCOMPATIBLE');
  await writeFile(join(root, 'config', 'permissions.yaml'), 'invalid now-ignored seed');
  await s.restart();
  expect(s.services.permissions.list().items.map((item) => item.id)).toEqual([builtInId]);
  expect((await s.services.platform.run(old.id)).snapshot).toEqual(old.snapshot);
  expect(configurationDatabase(s.dir, (db) => db.pragma('foreign_key_check'))).toEqual([]);
});
