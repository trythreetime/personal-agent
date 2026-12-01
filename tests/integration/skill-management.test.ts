import { afterEach, expect, test } from 'vitest';
import { mkdtemp, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createApp } from '../../apps/server/src/app.js';
import { configurationRows, rejectConfigurationWrites } from '../fixtures/configuration.js';
import {
  emptyUsage,
  AgentPlatform,
  SkillManagement,
  type AgentRuntime,
} from '../../packages/core/src/index.js';
import {
  LocalSkillCompiler,
  LocalFileStore,
  builtinTools,
  loadConfiguration,
} from '../../packages/infrastructure/src/index.js';
import type {
  SkillListDto,
  SkillWrite,
  SkillDetailDto,
} from '../../packages/contracts/src/index.js';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const compiler = new LocalSkillCompiler();
function input(revision: number, marker = 'old'): SkillWrite {
  return {
    document: `---\nname: project-test\ndisplayName: 项目测试技能\ndescription: 测试动态技能与来源\n---\n\n正文 ${marker}`,
    resources: { 'references/guide.md': '资源 ' + marker },
    workerIds: ['requirements-analyst'],
    expectedRevision: revision,
  };
}
class SkillRuntime implements AgentRuntime {
  async execute(...[plan, tools]: Parameters<AgentRuntime['execute']>) {
    const load = await tools
      .find((tool) => tool.id === 'load_skill')!
      .execute({ skillId: 'project-test' });
    const resource = await tools
      .find((tool) => tool.id === 'read_skill_resource')!
      .execute({ skillId: 'project-test', path: 'references/guide.md' });
    return {
      output: JSON.stringify({ load, resource, skills: plan.snapshot.worker.skillIds }),
      usage: emptyUsage(),
    };
  }
}
async function setup(runtime: AgentRuntime = new SkillRuntime()) {
  const dir = await mkdtemp(join(tmpdir(), 'skill-management-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const options = { root: resolve('.'), dataDir: dir, env: { AGENT_DEMO_MODE: 'true' }, runtime };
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
const list = async (s: Setup) => (await s.services.app.inject('/api/skills')).json<SkillListDto>();
async function save(
  s: Setup,
  marker = 'old',
  update = false,
  workerIds = ['requirements-analyst'],
) {
  return s.services.app.inject({
    method: update ? 'PUT' : 'POST',
    url: '/api/skills' + (update ? '/project-test' : ''),
    payload: { ...input((await list(s)).revision, marker), workerIds },
  });
}
async function task(s: Setup, text = 'fresh') {
  const created = await s.services.platform.createTask(
    { workerId: 'requirements-analyst', input: text },
    crypto.randomUUID(),
  );
  await expect
    .poll(async () => (await s.services.platform.task(created.id)).run.status)
    .toBe('succeeded');
  return s.services.platform.task(created.id);
}

test('技能列表不返回正文，新增/编辑/资源/绑定即时生效，重启恢复网页版本', async () => {
  const s = await setup();
  const initial = await list(s);
  expect(initial.items.map((item) => item.id)).toContain('requirement-analysis');
  expect(JSON.stringify(initial)).not.toMatch(/"document"|"resources"|apiKeyRef/);
  expect((await save(s)).statusCode).toBe(201);
  const first = (await task(s)).run;
  expect(first.output).toContain('正文 old');
  expect(first.output).toContain('资源 old');
  expect((await s.services.store.toolCalls(first.id)).map((call) => call.toolId)).toEqual([
    'load_skill',
    'read_skill_resource',
  ]);
  const old = (await s.services.app.inject('/api/skills/project-test')).json<SkillDetailDto>();
  expect(old.document).toBe(input(0).document);
  expect((await stat(join(s.dir, 'platform.sqlite'))).mode & 0o777).toBe(0o600);
  expect((await save(s, 'new', true)).statusCode).toBe(200);
  expect((await list(s)).items.find((item) => item.id === 'project-test')!.version).not.toBe(
    old.version,
  );
  expect((await task(s)).run.output).toContain('资源 new');
  // Updating MCP must retain Skill bindings; updating Skill must retain MCP bindings.
  const mcp = (await s.services.app.inject('/api/mcp')).json();
  const ref = mcp.items.find((item: { config: { id: string } }) => item.config.id === 'reference');
  expect(
    (
      await s.services.app.inject({
        method: 'PUT',
        url: '/api/mcp/reference',
        payload: {
          name: ref.name,
          config: { ...ref.config, enabled: false },
          workerIds: ref.workerIds,
          expectedRevision: mcp.revision,
        },
      })
    ).statusCode,
  ).toBe(200);
  expect(s.services.platform.listWorkers()[0]!.skills.map((skill) => skill.id)).toContain(
    'project-test',
  );
  expect((await save(s, 'newer', true)).statusCode).toBe(200);
  expect(s.services.platform.listWorkers()[0]!.tools).not.toContain('mcp_reference__read_note');
  await s.restart();
  expect((await task(s)).run.output).toContain('正文 newer');
  expect(
    (await s.services.platform.run(first.id)).snapshot.skills.find(
      (skill) => skill.id === 'project-test',
    )!.body,
  ).toBe('正文 old');
  expect((await save(s, 'newer', true, [])).statusCode).toBe(200);
  const unbound = await task(s);
  expect(unbound.run.output).toContain('SKILL_NOT_AUTHORIZED');
  expect(unbound.run.output).toContain('RESOURCE_FORBIDDEN');
  expect(
    (await s.services.store.toolCalls(unbound.run.id)).every((call) => call.status === 'denied'),
  ).toBe(true);
  await s.restart();
  expect(s.services.platform.listWorkers()[0]!.skills.map((skill) => skill.id)).not.toContain(
    'project-test',
  );
});

test.each([
  ['缺少元数据', '正文'],
  ['非法 YAML', '---\nname: [\n---\n正文'],
  ['缺少描述', '---\nname: valid\n---\n正文'],
  ['非法 ID', '---\nname: ../../escape\ndescription: bad\n---\n正文'],
  ['空正文', '---\nname: valid\ndescription: test\n---\n   '],
])('无效技能不会覆盖已有配置：%s', async (_, document) => {
  const s = await setup();
  const before = await list(s);
  const response = await s.services.app.inject({
    method: 'POST',
    url: '/api/skills',
    payload: { ...input(before.revision), document },
  });
  expect(response.statusCode).toBe(400);
  expect(response.json().code).toBe('INVALID_SKILL');
  expect(await list(s)).toEqual(before);
});

test('资源路径、文件类型、大小与版本摘要校验', () => {
  const source = input(0);
  for (const path of [
    '../.env',
    'references/../secret.txt',
    'assets//file.txt',
    '/assets/x.md',
    'references/x.js',
    'references\\x.md',
    'scripts/run.txt',
  ])
    expect(() => compiler.compile({ ...source, resources: { [path]: 'bad' } })).toThrow();
  expect(() =>
    compiler.compile({
      ...source,
      resources: Object.fromEntries(
        Array.from({ length: 65 }, (_, i) => ['assets/' + i + '.txt', '']),
      ),
    }),
  ).toThrow();
  expect(() =>
    compiler.compile({ ...source, resources: { 'assets/big.txt': '中'.repeat(700_000) } }),
  ).toThrow(expect.objectContaining({ code: 'SKILL_TOO_LARGE' }));
  expect(() =>
    compiler.compile({
      ...source,
      resources: Object.fromEntries(
        Array.from({ length: 5 }, (_, i) => ['assets/' + i + '.txt', 'x'.repeat(2_000_000)]),
      ),
    }),
  ).toThrow(expect.objectContaining({ code: 'SKILL_TOO_LARGE' }));
  expect(() => compiler.compile({ ...source, resources: { 'assets/bad.txt': '\0' } })).toThrow();
  const a = compiler.compile({ ...source, resources: { 'assets/a.md': 'A', 'assets/b.md': 'B' } });
  const b = compiler.compile({ ...source, resources: { 'assets/b.md': 'B', 'assets/a.md': 'A' } });
  expect(a.version).toBe(b.version);
  expect(
    compiler.compile({ ...source, resources: { 'assets/a.md': 'changed', 'assets/b.md': 'B' } })
      .version,
  ).not.toBe(a.version);
});

test('技能写接口允许超过普通 API 限制的合法文本，资源更新改变版本且可完整读取', async () => {
  const s = await setup();
  const value = input((await list(s)).revision);
  value.resources['references/guide.md'] = '合法文本'.repeat(25_000);
  const saved = await s.services.app.inject({ method: 'POST', url: '/api/skills', payload: value });
  expect(saved.statusCode).toBe(201);
  const detail = (await s.services.app.inject('/api/skills/project-test')).json<SkillDetailDto>();
  expect(detail.resources['references/guide.md']).toBe(value.resources['references/guide.md']);
  const changed = await s.services.app.inject({
    method: 'PUT',
    url: '/api/skills/project-test',
    payload: {
      ...value,
      resources: { 'references/guide.md': '仅修改资源' },
      expectedRevision: (await list(s)).revision,
    },
  });
  expect(changed.statusCode).toBe(200);
  expect(
    changed.json<SkillListDto>().items.find((item) => item.id === 'project-test')!.version,
  ).not.toBe(detail.version);
});

test('重复 ID、ID 修改、未知绑定、并发冲突和事务失败不覆盖有效配置', async () => {
  const s = await setup();
  expect((await save(s)).statusCode).toBe(201);
  const current = await list(s);
  expect((await save(s)).statusCode).toBe(409);
  const original = configurationRows(s.dir);
  const renamed = await s.services.app.inject({
    method: 'PUT',
    url: '/api/skills/project-test',
    payload: {
      ...input(current.revision),
      document: input(0).document.replace('name: project-test', 'name: other-skill'),
    },
  });
  expect(renamed.statusCode).toBe(409);
  expect((await save(s, 'bad', true, ['unknown'])).json().code).toBe('SKILL_WORKER_NOT_FOUND');
  expect(configurationRows(s.dir)).toEqual(original);
  const results = await Promise.all(
    ['first', 'second'].map((marker) =>
      s.services.app.inject({
        method: 'PUT',
        url: '/api/skills/project-test',
        payload: input(current.revision, marker),
      }),
    ),
  );
  expect(results.map((result) => result.statusCode).sort()).toEqual([200, 409]);
  const before = await list(s);
  const persistedBeforeFailure = configurationRows(s.dir);
  const allowWrites = rejectConfigurationWrites(s.dir, 'skill_resources');
  try {
    expect((await save(s, 'must not apply', true)).statusCode).toBe(500);
    expect(await list(s)).toEqual(before);
    expect((await task(s)).run.output).not.toContain('must not apply');
  } finally {
    allowWrites();
    expect(configurationRows(s.dir)).toEqual(persistedBeforeFailure);
  }
  const cross = await s.services.app.inject({
    method: 'POST',
    url: '/api/skills',
    headers: { origin: 'https://untrusted.example' },
    payload: input(before.revision),
  });
  expect(cross.statusCode).toBe(403);
});

test.each(['edit', 'unbind'])(
  '活动和排队任务固定技能正文、资源与绑定，新任务使用更新：%s',
  async (change) => {
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const delegate = new SkillRuntime();
    const runtime: AgentRuntime = {
      async execute(...args) {
        if (args[0].input === 'active') {
          entered();
          await gate;
        }
        return delegate.execute(...args);
      },
    };
    const s = await setup(runtime);
    await save(s);
    const active = await s.services.platform.createTask(
      { workerId: 'requirements-analyst', input: 'active' },
      crypto.randomUUID(),
    );
    await started;
    const queued = await s.services.platform.createTask(
      { workerId: 'requirements-analyst', input: 'queued' },
      crypto.randomUUID(),
    );
    expect(queued.run.status).toBe('queued');
    try {
      expect(
        (await save(s, 'new', true, change === 'unbind' ? [] : ['requirements-analyst']))
          .statusCode,
      ).toBe(200);
    } finally {
      release();
    }
    for (const value of [active, queued]) {
      await expect
        .poll(async () => (await s.services.platform.task(value.id)).run.status)
        .toBe('succeeded');
      const result = (await s.services.platform.task(value.id)).run.output!;
      expect(result).toContain('正文 old');
      expect(result).toContain('资源 old');
    }
    const fresh = (await task(s)).run.output!;
    expect(fresh).toContain(change === 'unbind' ? 'SKILL_NOT_AUTHORIZED' : '正文 new');
  },
);

test('技能绑定不能自动授予数字人缺少的工具或资源权限', async () => {
  const s = await setup();
  const loaded = await loadConfiguration(resolve('.'), { AGENT_DEMO_MODE: 'true' });
  const catalog = {
    ...loaded.catalog,
    workers: loaded.catalog.workers.map((worker) => ({
      ...worker,
      mcpServerIds: [],
      toolIds: worker.toolIds.filter((tool) => !tool.startsWith('mcp_')),
    })),
    policies: loaded.catalog.policies.map((policy) => ({
      ...policy,
      readSkillResources: false,
      allowedToolIds: policy.allowedToolIds.filter((tool) => !tool.startsWith('mcp_')),
    })),
  };
  const files = new LocalFileStore(join(s.dir, 'auth-uploads'), join(s.dir, 'auth-workspaces'));
  const platform = new AgentPlatform({
    catalog,
    tools: builtinTools(s.services.store, files),
    store: s.services.store,
    files,
    runtime: new SkillRuntime(),
    credentials: { available: () => true, resolve: () => 'unused' },
    logger: s.services.logger,
    limits: loaded.limits,
  });
  let persisted = false;
  const management = new SkillManagement(
    {
      isRetired: async () => false,
      load: async () => null,
      save: async () => {
        persisted = true;
      },
    },
    compiler,
    platform,
  );
  await expect(management.save(input(0))).rejects.toMatchObject({
    code: 'SKILL_TOOLS_NOT_AUTHORIZED',
  });
  expect(persisted).toBe(false);
  expect(platform.listWorkers()[0]!.skills.map((skill) => skill.id)).not.toContain('project-test');
});
