import { afterEach, expect, test } from 'vitest';
import { mkdtemp, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/server/src/app.js';
import { configurationRows, rejectConfigurationWrites } from '../fixtures/configuration.js';
import {
  emptyUsage,
  AgentPlatform,
  SkillManagement,
  McpManagement,
  WorkerManagement,
  ManagementSettings,
  type AgentRuntime,
} from '../../packages/core/src/index.js';
import {
  LegacyManagementSettingsLoader,
  loadConfiguration,
  LocalFileStore,
  builtinTools,
  LocalSkillCompiler,
} from '../../packages/infrastructure/src/index.js';
import type {
  WorkerWrite,
  WorkerConfigDto,
  WorkerListDto,
} from '../../packages/contracts/src/index.js';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const runtime: AgentRuntime = {
  async execute(plan, tools) {
    const skill = tools.find((tool) => tool.id === 'load_skill');
    const note = tools.find((tool) => tool.id === 'mcp_reference__read_note');
    return {
      output: JSON.stringify({
        name: plan.snapshot.worker.name,
        instructions: plan.snapshot.worker.instructions,
        skill:
          skill && plan.snapshot.skills[0]
            ? await skill.execute({ skillId: plan.snapshot.skills[0].id })
            : null,
        note: note ? await note.execute({ noteId: 'platform-overview' }) : null,
        tools: tools.map((tool) => tool.id),
      }),
      usage: emptyUsage(),
    };
  },
};
async function setup(agent: AgentRuntime = runtime) {
  const dir = await mkdtemp(join(tmpdir(), 'worker-management-'));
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
const list = async (s: Setup) =>
  (await s.services.app.inject('/api/workers')).json<WorkerListDto>();
async function value(s: Setup): Promise<WorkerWrite> {
  return {
    id: 'repo-analyst',
    name: '仓库分析师',
    role: '代码分析',
    description: '分析仓库资料并标注来源',
    instructions: '先加载技能，再查询资料，区分事实与建议。',
    modelId: 'local-demo',
    permissionPolicyId: 'analyst-readonly',
    status: 'active',
    skillIds: ['requirement-analysis'],
    mcpServerIds: ['reference'],
    expectedRevision: (await list(s)).revision,
  };
}
async function save(s: Setup, input?: WorkerWrite, update = false) {
  return s.services.app.inject({
    method: update ? 'PUT' : 'POST',
    url: '/api/workers' + (update ? '/repo-analyst' : ''),
    payload: input ?? (await value(s)),
  });
}
async function task(s: Setup, input = '分析仓库') {
  const created = await s.services.platform.createTask(
    { workerId: 'repo-analyst', input },
    crypto.randomUUID(),
  );
  await expect
    .poll(async () => (await s.services.platform.task(created.id)).run.status)
    .toBe('succeeded');
  return s.services.platform.task(created.id);
}

test('网页配置新增、编辑、绑定、授权调用、停用和重启恢复，历史保持原身份', async () => {
  const s = await setup();
  expect((await save(s)).statusCode).toBe(201);
  const old = await task(s);
  expect(old.run.output).toContain('青禾');
  expect(old.run.output).toContain('需求分析');
  expect((await s.services.store.toolCalls(old.run.id)).map((call) => call.toolId)).toEqual([
    'load_skill',
    'mcp_reference__read_note',
  ]);
  expect(s.services.skills.list().items[0]!.workerIds).toContain('repo-analyst');
  expect(s.services.mcp.list().items[0]!.workerIds).toContain('repo-analyst');
  expect((await stat(join(s.dir, 'platform.sqlite'))).mode & 0o777).toBe(0o600);
  const updated = {
    ...(await value(s)),
    name: '新仓库分析师',
    instructions: '新职责',
    skillIds: [],
    mcpServerIds: [],
    status: 'disabled' as const,
  };
  expect((await save(s, updated, true)).statusCode).toBe(200);
  await expect(task(s)).rejects.toMatchObject({ code: 'WORKER_DISABLED' });
  expect((await s.services.platform.task(old.id)).workerName).toBe('仓库分析师');
  const sessions = await s.services.store.listSessions('repo-analyst', 10, 0);
  expect(sessions.items).toHaveLength(1);
  await s.restart();
  const config = (
    await s.services.app.inject('/api/workers/repo-analyst/config')
  ).json<WorkerConfigDto>();
  expect(config).toMatchObject({
    name: updated.name,
    instructions: '新职责',
    status: 'disabled',
    skillIds: [],
    mcpServerIds: [],
  });
  expect((await s.services.platform.run(old.run.id)).snapshot.worker.name).toBe('仓库分析师');
  expect(
    (
      await save(
        s,
        { ...(await value(s)), name: updated.name, skillIds: [], mcpServerIds: [] },
        true,
      )
    ).statusCode,
  ).toBe(200);
  const fresh = await task(s);
  expect(fresh.run.output).not.toContain('mcp_reference__read_note');
  expect((await s.services.store.listSessions('repo-analyst', 10, 0)).items).toHaveLength(2);
});

test('重复 ID、不可变 ID、未知引用和非法输入不写入；选项不泄露供应商凭证', async () => {
  const s = await setup();
  expect((await save(s)).statusCode).toBe(201);
  const before = configurationRows(s.dir);
  expect((await save(s)).statusCode).toBe(409);
  expect((await save(s, { ...(await value(s)), id: 'renamed' }, true)).statusCode).toBe(409);
  for (const patch of [
    { id: '../bad' },
    { instructions: ' ' },
    { modelId: 'missing' },
    { permissionPolicyId: 'missing' },
    { skillIds: ['missing'] },
    { mcpServerIds: ['missing'] },
    { toolIds: ['shell'] },
  ]) {
    expect(
      (await save(s, { ...(await value(s)), ...patch } as WorkerWrite, true)).statusCode,
    ).toBeGreaterThanOrEqual(400);
  }
  expect(configurationRows(s.dir)).toEqual(before);
  const options = await s.services.app.inject('/api/worker-options');
  expect(options.statusCode).toBe(200);
  expect(options.body).not.toMatch(/apiKeyRef|baseURL|bearerToken|envRefs|instructions/);
  expect(options.json().models.some((model: { id: string }) => model.id === 'local-demo')).toBe(
    true,
  );
  const cross = await s.services.app.inject({
    method: 'POST',
    url: '/api/workers',
    headers: { origin: 'https://untrusted.example' },
    payload: await value(s),
  });
  expect(cross.statusCode).toBe(403);
});

test('跨管理页并发修订冲突、绑定双向同步及事务失败保证整体不变', async () => {
  const s = await setup();
  await save(s);
  const draft = await value(s);
  const mcp = s.services.mcp.list();
  const reference = mcp.items[0]!;
  const replies = await Promise.all([
    save(s, { ...draft, name: '更新的数字人' }, true),
    s.services.app.inject({
      method: 'PUT',
      url: '/api/mcp/reference',
      payload: {
        name: reference.name,
        config: reference.config,
        workerIds: ['requirements-analyst'],
        expectedRevision: mcp.revision,
      },
    }),
  ]);
  // Different resource edits can both succeed; if a binding is stale it must conflict.
  expect(
    replies.map((r) => r.statusCode).filter((code) => code === 200).length,
  ).toBeGreaterThanOrEqual(1);
  expect((await save(s, draft, true)).statusCode).toBe(409);
  const skill = s.services.skills.detail('requirement-analysis');
  const staleWorker = await value(s);
  expect(
    (
      await s.services.app.inject({
        method: 'PUT',
        url: '/api/skills/requirement-analysis',
        payload: {
          document: skill.document,
          resources: skill.resources,
          workerIds: ['requirements-analyst'],
          expectedRevision: skill.revision,
        },
      })
    ).statusCode,
  ).toBe(200);
  expect((await save(s, staleWorker, true)).statusCode).toBe(409);
  expect((await s.services.app.inject('/api/workers/repo-analyst/config')).json().skillIds).toEqual(
    [],
  );
  const before = await list(s),
    beforeMcp = s.services.mcp.list(),
    beforeSkills = s.services.skills.list();
  const persistedBeforeFailure = configurationRows(s.dir);
  const allowWrites = rejectConfigurationWrites(s.dir, 'worker_mcp_servers');
  try {
    expect((await save(s, { ...(await value(s)), name: 'must not apply' }, true)).statusCode).toBe(
      500,
    );
    expect(await list(s)).toEqual(before);
    expect(s.services.mcp.list()).toEqual(beforeMcp);
    expect(s.services.skills.list()).toEqual(beforeSkills);
  } finally {
    allowWrites();
    expect(configurationRows(s.dir)).toEqual(persistedBeforeFailure);
  }
  await s.restart();
  expect(await list(s)).toEqual(before);
});

test('活动和排队任务使用旧数字人快照，修改和停用不改变已提交任务', async () => {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const gate = new Promise<void>((resolve) => {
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
  await save(s);
  const active = await s.services.platform.createTask(
    { workerId: 'repo-analyst', input: 'active' },
    crypto.randomUUID(),
  );
  await entered;
  const queued = await s.services.platform.createTask(
    { workerId: 'repo-analyst', input: 'queued' },
    crypto.randomUUID(),
  );
  try {
    expect(
      (
        await save(
          s,
          {
            ...(await value(s)),
            name: '新身份',
            instructions: '新职责',
            status: 'disabled',
            skillIds: [],
            mcpServerIds: [],
          },
          true,
        )
      ).statusCode,
    ).toBe(200);
  } finally {
    release();
  }
  for (const created of [active, queued]) {
    await expect
      .poll(async () => (await s.services.platform.task(created.id)).run.status)
      .toBe('succeeded');
    const output = (await s.services.platform.task(created.id)).run.output!;
    expect(output).toContain('仓库分析师');
    expect(output).toContain('青禾');
    expect(output).not.toContain('新职责');
  }
  await expect(task(s)).rejects.toMatchObject({ code: 'WORKER_DISABLED' });
});

test('旧配置导入器优先读取统一 JSON，不回退且拒绝损坏文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'management-import-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const loaded = await loadConfiguration(resolve('.'), { AGENT_DEMO_MODE: 'true' });
  const seed = {
    workers: { revision: 0, entries: loaded.catalog.workers },
    skills: { revision: 0, entries: [] },
    mcp: { revision: 0, entries: [], secrets: {} },
  };
  const legacy = {
    revision: 7,
    entries: [{ ...loaded.skillSources[0]!, workerIds: ['requirements-analyst'] }],
  };
  await writeFile(join(dir, 'skill-settings.json'), JSON.stringify(legacy));
  const legacyMcp = {
    revision: 4,
    entries: [
      {
        name: '旧资料服务',
        config: loaded.mcpServers[0]!,
        workerIds: ['requirements-analyst'],
        configurationRevision: 3,
      },
    ],
    secrets: { reference: 'legacy-test-token' },
  };
  await writeFile(join(dir, 'mcp-settings.json'), JSON.stringify(legacyMcp));
  const store = new LegacyManagementSettingsLoader(join(dir, 'management-settings.json'));
  const migrated = await store.load(seed);
  expect(migrated.skills).toEqual(legacy);
  expect(migrated.mcp).toEqual(legacyMcp);
  await writeFile(join(dir, 'management-settings.json'), JSON.stringify(migrated));
  await writeFile(join(dir, 'skill-settings.json'), 'broken old file');
  expect(await store.load(seed)).toEqual(migrated);
  await writeFile(join(dir, 'management-settings.json'), '{}');
  await expect(store.load(seed)).rejects.toMatchObject({ code: 'MANAGEMENT_SETTINGS_INVALID' });
});

test('新数字人的技能绑定不能扩大策略权限，失败前不持久化', async () => {
  const s = await setup();
  const loaded = await loadConfiguration(resolve('.'), { AGENT_DEMO_MODE: 'true' });
  const catalog = {
    ...loaded.catalog,
    workers: loaded.catalog.workers.map((worker) => ({
      ...worker,
      skillIds: [],
      mcpServerIds: [],
      toolIds: ['load_skill', 'read_file'],
    })),
    policies: loaded.catalog.policies.map((policy) => ({
      ...policy,
      readSkillResources: false,
      allowedToolIds: ['load_skill', 'read_file'],
    })),
  };
  const files = new LocalFileStore(join(s.dir, 'auth-uploads'), join(s.dir, 'auth-workspaces'));
  const platform = new AgentPlatform({
    catalog,
    tools: builtinTools(s.services.store, files),
    store: s.services.store,
    files,
    runtime,
    credentials: { available: () => true, resolve: () => 'unused' },
    logger: s.services.logger,
    limits: loaded.limits,
  });
  const state = {
    workers: { revision: 0, entries: catalog.workers },
    skills: {
      revision: 0,
      entries: loaded.skillSources.map((source) => ({ ...source, workerIds: [] })),
    },
    mcp: { revision: 0, entries: [], secrets: {} },
  };
  let persisted = false;
  const settings = new ManagementSettings(
    {
      isIdRetired: async () => false,
      save: async () => {
        persisted = true;
      },
    },
    state,
  );
  const skills = new SkillManagement(
    settings.skillStore(),
    new LocalSkillCompiler(),
    platform,
    settings,
  );
  const mcp = new McpManagement(
    settings.mcpStore(),
    {
      inspect: async () => [],
      prepare: async () => {
        throw new Error('No MCP call expected');
      },
    },
    platform,
    settings,
  );
  await skills.initialize([]);
  await mcp.initialize([]);
  const workers = new WorkerManagement(
    settings,
    platform,
    skills,
    mcp,
    () => platform.workerOptions().models,
  );
  await expect(
    workers.save({ ...(await value(s)), expectedRevision: 0, mcpServerIds: [] }),
  ).rejects.toMatchObject({ code: 'SKILL_TOOLS_NOT_AUTHORIZED' });
  expect(persisted).toBe(false);
  expect(platform.listWorkers().some((worker) => worker.id === 'repo-analyst')).toBe(false);
});

test('演示模式不覆盖持久化的供应商模型，任务仍固定使用演示模型', async () => {
  const s = await setup();
  const original = s.services.workers.detail('requirements-analyst');
  expect(original.modelId).toBe('deepseek');
  const { revision, ...config } = original;
  expect(
    (
      await s.services.app.inject({
        method: 'PUT',
        url: '/api/workers/requirements-analyst',
        payload: { ...config, expectedRevision: revision },
      })
    ).statusCode,
  ).toBe(200);
  const created = await s.services.platform.createTask(
    { workerId: 'requirements-analyst', input: 'demo' },
    crypto.randomUUID(),
  );
  expect((await s.services.platform.run(created.run.id)).snapshot.model.provider).toBe('demo');
  expect(s.services.workers.detail('requirements-analyst').modelId).toBe('deepseek');
  await s.restart();
  expect(s.services.workers.detail('requirements-analyst').modelId).toBe('deepseek');
  expect(s.services.platform.listWorkers()[0]!.mode).toBe('demo');
});
