import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/server/src/app.js';
import type { BootstrapOptions } from '../../apps/server/src/bootstrap/index.js';
import { emptyUsage, type AgentRuntime } from '../../packages/core/src/index.js';
import type { ModelDiscovery, ModelProbe } from '../../packages/contracts/src/index.js';
import { modelServer } from '../fixtures/model-server.js';
import { configurationDatabase, configurationRows } from '../fixtures/configuration.js';
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
const runtime: AgentRuntime = {
  async execute(plan) {
    return { output: plan.model.model, usage: emptyUsage() };
  },
};
async function setup(options: Partial<BootstrapOptions> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'model-management-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const args = {
    root: resolve('.'),
    dataDir: dir,
    env: { DEEPSEEK_API_KEY: 'fixture-env-key', DEEPSEEK_BASE_URL: 'http://127.0.0.1:1/v1' },
    runtime,
    ...options,
  };
  let services = await createApp(args);
  cleanup.push(() => services.app.close());
  return {
    dir,
    get services() {
      return services;
    },
    async restart() {
      await services.app.close();
      services = await createApp(args);
    },
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;
function draft(patch: Partial<ModelProbe> = {}): ModelProbe {
  return {
    id: 'custom',
    name: '自定义模型',
    provider: 'openai-compatible',
    protocol: 'chat_completions',
    baseURL: 'http://127.0.0.1:1/v1',
    model: 'fixture-model-v1',
    enabled: true,
    maxOutputTokens: 2048,
    credentialMode: 'managed',
    apiKey: 'fixture-model-key-1',
    ...patch,
  };
}
async function save(
  s: Setup,
  input: ModelProbe,
  update = false,
  revision = s.services.models.list().revision,
) {
  return s.services.app.inject({
    method: update ? 'PUT' : 'POST',
    url: '/api/models' + (update ? '/' + input.id : ''),
    payload: { ...input, expectedRevision: revision },
  });
}
async function bind(s: Setup, modelId = 'custom') {
  const { revision, ...config } = s.services.workers.detail('requirements-analyst');
  await s.services.workers.save({ ...config, modelId, expectedRevision: revision }, config.id);
}
async function task(s: Setup, input = '执行') {
  const created = await s.services.platform.createTask(
    { workerId: 'requirements-analyst', input },
    crypto.randomUUID(),
  );
  await expect
    .poll(async () => (await s.services.platform.task(created.id)).run.status)
    .toBe('succeeded');
  return s.services.platform.task(created.id);
}
function publicInput(s: Setup, id = 'custom', patch: Partial<ModelProbe> = {}): ModelProbe {
  const { revision, ready, hasManagedKey, workerCount, ...config } = s.services.models.detail(id);
  return { ...config, ...patch };
}

function discovery(input: ModelProbe): ModelDiscovery {
  const { id, baseURL, credentialMode, envKeyRef, apiKey, clearApiKey } = input;
  return { id, baseURL, credentialMode, envKeyRef, apiKey, clearApiKey };
}

test('获取供应商模型支持草稿、已保存及环境凭证，仅返回去重 ID，不保存草稿或创建任务', async () => {
  const server = await modelServer({
    modelList: {
      data: [
        { id: 'z-model', metadata: 'private-provider-metadata' },
        { id: 'a/model' },
        { id: 'z-model' },
      ],
    },
  });
  cleanup.push(server.close);
  const s = await setup();
  await save(s, draft());
  const before = configurationRows(s.dir);
  const inputs = [
    draft({ id: 'unsaved', baseURL: server.url + '/', apiKey: 'draft-only-key' }),
    publicInput(s, 'custom', { baseURL: server.url }),
    draft({
      baseURL: server.url,
      credentialMode: 'environment',
      apiKey: undefined,
      envKeyRef: 'env:DEEPSEEK_API_KEY',
    }),
  ];
  for (const input of inputs) {
    const response = await s.services.app.inject({
      method: 'POST',
      url: '/api/models/discover',
      payload: discovery(input),
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ items: ['a/model', 'z-model'] });
    expect(response.body).not.toMatch(/key|private-provider-metadata|MODEL_WEB_/);
  }
  expect(server.requests.map((r) => [r.path, r.authorization])).toEqual([
    ['/v1/models', 'Bearer draft-only-key'],
    ['/v1/models', 'Bearer fixture-model-key-1'],
    ['/v1/models', 'Bearer fixture-env-key'],
  ]);
  expect(configurationRows(s.dir)).toEqual(before);
  expect((await s.services.store.resetStatistics()).tasks).toBe(0);
});

test('获取模型校验地址、凭证及来源，不接受缺失或已清除凭证', async () => {
  const s = await setup();
  await save(s, draft());
  const input = discovery(publicInput(s));
  for (const patch of [
    { baseURL: 'https://user:secret@example.com/v1' },
    { baseURL: 'file:///tmp/models' },
    { baseURL: 'https://example.com/v1?key=secret' },
    { credentialMode: 'environment', envKeyRef: 'env:MODEL_WEB_PRIVATE_TOKEN' },
    { credentialMode: 'environment', envKeyRef: 'env:DEEPSEEK_API_KEY', apiKey: 'extra-key' },
  ]) {
    const response = await s.services.app.inject({
      method: 'POST',
      url: '/api/models/discover',
      payload: { ...input, ...patch },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('INVALID_INPUT');
  }
  for (const patch of [
    { id: 'unsaved' },
    { clearApiKey: true },
    { credentialMode: 'environment', envKeyRef: 'env:MISSING_KEY' },
  ]) {
    const response = await s.services.app.inject({
      method: 'POST',
      url: '/api/models/discover',
      payload: { ...input, ...patch },
    });
    expect(response.json().code).toBe('MODEL_NOT_CONFIGURED');
  }
  expect(
    (
      await s.services.app.inject({
        method: 'POST',
        url: '/api/models/discover',
        headers: { origin: 'https://untrusted.example' },
        payload: input,
      })
    ).statusCode,
  ).toBe(403);
});

test.each([401, 404, 500])('获取模型遇到 HTTP %s 返回脱敏提示并保留配置', async (status) => {
  const server = await modelServer({ status });
  cleanup.push(server.close);
  const s = await setup();
  const before = configurationRows(s.dir);
  const response = await s.services.app.inject({
    method: 'POST',
    url: '/api/models/discover',
    payload: discovery(draft({ baseURL: server.url })),
  });
  expect(response.statusCode).toBe(400);
  expect(response.json().code).toBe(
    status === 401 ? 'MODEL_AUTH_FAILED' : 'MODEL_DISCOVERY_UNAVAILABLE',
  );
  expect(response.body).not.toMatch(/fixture rejected|fixture-model-key/);
  expect(configurationRows(s.dir)).toEqual(before);
});

test.each([
  { data: [] },
  { data: [{ id: 'valid' }, { id: '' }] },
  { models: ['wrong-shape'] },
  { data: [{ id: 'model', metadata: 'x'.repeat(1_048_576) }] },
])('获取模型处理空列表、无效结构和过大响应 %#', async (modelList) => {
  const server = await modelServer({ modelList });
  cleanup.push(server.close);
  const s = await setup();
  const response = await s.services.app.inject({
    method: 'POST',
    url: '/api/models/discover',
    payload: discovery(draft({ baseURL: server.url })),
  });
  if (modelList.data?.length === 0) expect(response.json()).toEqual({ items: [] });
  else {
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('MODEL_DISCOVERY_FAILED');
    expect(response.body).not.toContain('metadata');
  }
});

test('获取模型超时、重定向及关闭服务时安全失败，不回显草稿密钥', async () => {
  const s = await setup();
  const target = await modelServer();
  const redirect = await modelServer({ redirectTo: target.url + '/models' });
  cleanup.push(target.close, redirect.close);
  const redirected = await s.services.app.inject({
    method: 'POST',
    url: '/api/models/discover',
    payload: discovery(draft({ baseURL: redirect.url })),
  });
  expect(redirected.json().code).toBe('MODEL_DISCOVERY_FAILED');
  expect(target.requests).toHaveLength(0);
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
  const timeout = await s.services.app.inject({
    method: 'POST',
    url: '/api/models/discover',
    payload: discovery(draft()),
  });
  expect(timeout.json().code).toBe('MODEL_DISCOVERY_FAILED');
  vi.restoreAllMocks();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = await modelServer({
    async beforeReply() {
      entered();
      await gate;
    },
  });
  cleanup.push(server.close);
  const pending = s.services.app.inject({
    method: 'POST',
    url: '/api/models/discover',
    payload: discovery(draft({ baseURL: server.url })),
  });
  await started;
  try {
    await s.services.models.close();
    const response = await pending;
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain('fixture-model-key');
  } finally {
    release();
  }
  expect((await s.services.store.modelSettings().load()).secrets).toEqual({});
});

test('模型网页新增、编辑、启停和数字人绑定持久化，管理 DTO 不回显密钥或内部引用', async () => {
  const s = await setup(),
    workerRevision = s.services.workers.list().revision;
  expect((await save(s, draft())).statusCode).toBe(201);
  const list = await s.services.app.inject('/api/models'),
    detail = await s.services.app.inject('/api/models/custom');
  expect(list.body + detail.body).not.toMatch(/fixture-model-key-1|MODEL_WEB_|apiKeyRef/);
  expect(detail.json()).toMatchObject({ hasManagedKey: true, ready: true, workerCount: 0 });
  expect(s.services.workers.list().revision).toBe(workerRevision + 1);
  await bind(s);
  expect(s.services.models.detail('custom').workerCount).toBe(1);
  const old = await task(s);
  expect(old.run.output).toBe('fixture-model-v1');
  const updated = publicInput(s, 'custom', {
    name: '更新模型',
    model: 'fixture-model-v2',
    enabled: false,
  });
  expect((await save(s, updated, true)).statusCode).toBe(200);
  await expect(task(s)).rejects.toMatchObject({ code: 'WORKER_DISABLED' });
  expect(s.services.platform.listWorkers()[0]!.ready).toBe(false);
  expect((await save(s, { ...updated, enabled: true }, true)).statusCode).toBe(200);
  expect((await task(s)).run.output).toBe('fixture-model-v2');
  expect((await s.services.store.getRun(old.run.id))!.snapshot.model.model).toBe(
    'fixture-model-v1',
  );
  await s.restart();
  expect(s.services.models.detail('custom')).toMatchObject({
    name: '更新模型',
    ready: true,
    hasManagedKey: true,
    workerCount: 1,
  });
  expect((await task(s)).run.output).toBe('fixture-model-v2');
  expect(s.services.workers.options().models.find((model) => model.id === 'custom')?.ready).toBe(
    true,
  );
});

test('清除当前凭证不影响旧引用，改为环境变量后可用，保留环境引用但不回显值', async () => {
  const s = await setup();
  await save(s, draft());
  await bind(s);
  const before = await task(s);
  const oldRef = (await s.services.store.getRun(before.run.id))!.snapshot.model.apiKeyRef;
  const response = await save(s, publicInput(s, 'custom', { clearApiKey: true }), true);
  expect(response.statusCode).toBe(200);
  expect(s.services.models.detail('custom')).toMatchObject({ ready: false, hasManagedKey: false });
  await expect(task(s)).rejects.toMatchObject({ code: 'MODEL_NOT_CONFIGURED' });
  expect(
    configurationDatabase(s.dir, (db) =>
      db.prepare('SELECT value FROM model_credentials WHERE ref=?').get(oldRef),
    ),
  ).toEqual({ value: 'fixture-model-key-1' });
  expect(
    (
      await save(
        s,
        publicInput(s, 'custom', {
          credentialMode: 'environment',
          envKeyRef: 'env:DEEPSEEK_API_KEY',
        }),
        true,
      )
    ).statusCode,
  ).toBe(200);
  expect(s.services.models.detail('custom')).toMatchObject({
    ready: true,
    credentialMode: 'environment',
    envKeyRef: 'env:DEEPSEEK_API_KEY',
    hasManagedKey: false,
  });
  expect(JSON.stringify(s.services.models.list())).not.toContain('fixture-env-key');
});

test('模型校验、重复 ID、旧修订、跨站及并发保存不会覆盖已保存配置', async () => {
  const s = await setup();
  const rev = s.services.models.list().revision;
  expect((await save(s, draft({ baseURL: 'https://user:secret@example.com/v1' }))).statusCode).toBe(
    400,
  );
  expect((await save(s, draft({ baseURL: 'not-a-url' }))).statusCode).toBe(400);
  expect((await save(s, draft({ id: 'local-demo' }))).statusCode).toBe(409);
  expect(
    (
      await s.services.app.inject({
        method: 'POST',
        url: '/api/models',
        headers: { origin: 'https://untrusted.example' },
        payload: { ...draft(), expectedRevision: rev },
      })
    ).statusCode,
  ).toBe(403);
  const results = await Promise.all([save(s, draft(), false, rev), save(s, draft(), false, rev)]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  expect((await save(s, draft())).json().code).toBe('MODEL_ID_EXISTS');
  const detail = s.services.workers.detail('requirements-analyst');
  expect((await save(s, publicInput(s, 'custom', { name: '更新' }), true)).statusCode).toBe(200);
  const { revision, ...worker } = detail;
  await expect(
    s.services.workers.save({ ...worker, expectedRevision: revision }, worker.id),
  ).rejects.toMatchObject({ code: 'WORKER_REVISION_CONFLICT' });
});

test('SQL 中段失败回滚模型、密钥及修订，不发布未持久化配置', async () => {
  const s = await setup();
  const before = configurationRows(s.dir),
    list = s.services.models.list();
  configurationDatabase(s.dir, (db) =>
    db.exec(
      "CREATE TRIGGER fail_model BEFORE INSERT ON model_credentials BEGIN SELECT RAISE(ABORT,'fixture model failure'); END;",
    ),
  );
  try {
    const result = await save(s, draft());
    expect(result.json().code).toBe('MODEL_SETTINGS_SAVE_FAILED');
  } finally {
    configurationDatabase(s.dir, (db) => db.exec('DROP TRIGGER fail_model'));
  }
  expect(configurationRows(s.dir)).toEqual(before);
  expect(s.services.models.list()).toEqual(list);
  await s.restart();
  expect(s.services.models.list()).toEqual(list);
});

test.each(['chat_completions', 'responses'] as const)(
  '真实 SDK 连接测试验证 %s，不保存草稿或创建业务任务',
  async (protocol) => {
    const server = await modelServer();
    cleanup.push(server.close);
    const s = await setup(),
      p = draft({
        baseURL: server.url,
        protocol,
        provider: protocol === 'responses' ? 'openai' : 'openai-compatible',
      });
    const before = configurationRows(s.dir);
    const result = await s.services.app.inject({
      method: 'POST',
      url: '/api/models/probe',
      payload: p,
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json().latencyMs).toBeGreaterThanOrEqual(0);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]!.authorization).toBe('Bearer fixture-model-key-1');
    expect(server.requests[0]!.path).toBe(
      protocol === 'responses' ? '/v1/responses' : '/v1/chat/completions',
    );
    expect(configurationRows(s.dir)).toEqual(before);
    expect((await s.services.store.resetStatistics()).tasks).toBe(0);
    expect((await s.services.store.modelSettings().load()).secrets).toEqual({});
  },
);

test('连接失败返回脱敏错误，保存凭证后留空测试可复用已有密钥', async () => {
  const failure = await modelServer({ status: 401 });
  cleanup.push(failure.close);
  const s = await setup();
  await save(s, draft({ baseURL: failure.url }));
  const result = await s.services.app.inject({
    method: 'POST',
    url: '/api/models/probe',
    payload: publicInput(s),
  });
  expect(result.statusCode).toBe(400);
  expect(result.json().code).toBe('MODEL_AUTH_FAILED');
  expect(result.body).not.toMatch(/fixture-model-key-1|fixture rejected/);
  expect(failure.requests[0]!.authorization).toBe('Bearer fixture-model-key-1');
});

test('模型参数与密钥轮换不会改变活动及排队任务的快照，重启后旧密钥仍可解析', async () => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  const server = await modelServer({
    async beforeReply(_body, index) {
      if (index === 1) {
        entered();
        await gate;
      }
    },
  });
  cleanup.push(server.close);
  const s = await setup({ runtime: undefined });
  await save(s, draft({ baseURL: server.url }));
  await bind(s);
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
    expect(
      (
        await save(
          s,
          publicInput(s, 'custom', { apiKey: 'fixture-model-key-2', model: 'fixture-model-v2' }),
          true,
        )
      ).statusCode,
    ).toBe(200);
  } finally {
    release();
  }
  for (const created of [active, queued])
    await expect
      .poll(async () => (await s.services.platform.task(created.id)).run.status)
      .toBe('succeeded');
  await task(s, 'new');
  expect(server.requests.map((r) => r.authorization)).toEqual([
    'Bearer fixture-model-key-1',
    'Bearer fixture-model-key-1',
    'Bearer fixture-model-key-2',
  ]);
  expect(server.requests.map((r) => r.body.model)).toEqual([
    'fixture-model-v1',
    'fixture-model-v1',
    'fixture-model-v2',
  ]);
  const oldRef = (await s.services.store.getRun(queued.run.id))!.snapshot.model.apiKeyRef;
  await s.restart();
  expect((await s.services.store.modelSettings().load()).secrets[oldRef]?.value).toBe(
    'fixture-model-key-1',
  );
});

test('恢复出厂设置及历史备份恢复保留当前模型环境，模型目录重启不被文件种子覆盖', async () => {
  const s = await setup();
  await save(s, draft());
  const p = await s.services.factoryReset.preview(),
    { sessions, tasks, uploads } = p.current;
  const reset = await s.services.app.inject({
    method: 'POST',
    url: '/api/system/factory-reset',
    payload: {
      confirmation: '恢复出厂设置',
      expectedRevisions: p.revisions,
      expectedStatistics: { sessions, tasks, uploads },
    },
  });
  expect(reset.statusCode, reset.body).toBe(200);
  const source = reset.json().backupId;
  expect(s.services.models.detail('custom').ready).toBe(true);
  await save(
    s,
    publicInput(s, 'custom', { name: '当前模型环境', apiKey: 'fixture-model-key-new' }),
    true,
  );
  const before = s.services.models.list(),
    preview = await s.services.backupRestore.preview(source);
  const restored = await s.services.app.inject({
    method: 'POST',
    url: '/api/system/restore-backup',
    payload: {
      backupId: source,
      backupVersion: preview.backupVersion,
      confirmation: '恢复备份',
      expectedRevisions: preview.revisions,
      expectedStatistics: {
        sessions: preview.current.sessions,
        tasks: preview.current.tasks,
        uploads: preview.current.uploads,
      },
    },
  });
  expect(restored.statusCode, restored.body).toBe(200);
  expect(s.services.models.list()).toEqual(before);
  await s.restart();
  expect(s.services.models.list()).toEqual(before);
  expect(
    (await s.services.store.modelSettings().load()).entries.find((model) => model.id === 'custom')
      ?.name,
  ).toBe('当前模型环境');
});

test('网页模型配置成为权威来源，重启时环境模型名覆盖不改写已保存参数', async () => {
  const env = {
    DEEPSEEK_API_KEY: 'fixture-env-key',
    DEEPSEEK_MODEL: 'initial-seed',
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:1/v1',
  };
  const s = await setup({ env });
  expect(s.services.models.detail('deepseek').model).toBe('initial-seed');
  expect(
    (await save(s, publicInput(s, 'deepseek', { model: 'web-owned-model' }), true)).statusCode,
  ).toBe(200);
  env.DEEPSEEK_MODEL = 'changed-file-env';
  await s.restart();
  expect(s.services.models.detail('deepseek').model).toBe('web-owned-model');
  expect((await task(s)).run.output).toBe('web-owned-model');
});

test('关闭服务中止在途模型测试，草稿凭证不会写入目录', async () => {
  let enter!: () => void;
  const started = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const s = await setup({
    modelTester: {
      async test(_model, _key, signal) {
        enter();
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      },
    },
  });
  const pending = s.services.app.inject({
    method: 'POST',
    url: '/api/models/probe',
    payload: draft(),
  });
  await started;
  await s.services.models.close();
  const response = await pending;
  expect(response.statusCode).toBe(503);
  expect((await s.services.store.modelSettings().load()).secrets).toEqual({});
});

test('密钥更新后重启，原排队任务仍通过旧凭证执行，新任务使用新凭证', async () => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  const server = await modelServer({
    async beforeReply(_body, index) {
      if (index === 1) {
        entered();
        await gate;
      }
    },
  });
  cleanup.push(server.close);
  const s = await setup({ runtime: undefined });
  await save(s, draft({ baseURL: server.url }));
  await bind(s);
  await s.services.platform.createTask(
    { workerId: 'requirements-analyst', input: 'active-before-restart' },
    crypto.randomUUID(),
  );
  await started;
  const queued = await s.services.platform.createTask(
    { workerId: 'requirements-analyst', input: 'queued-before-restart' },
    crypto.randomUUID(),
  );
  try {
    expect(
      (
        await save(
          s,
          publicInput(s, 'custom', { apiKey: 'fixture-model-key-2', model: 'fixture-model-v2' }),
          true,
        )
      ).statusCode,
    ).toBe(200);
    await s.restart();
  } finally {
    release();
  }
  await expect
    .poll(async () => (await s.services.platform.task(queued.id)).run.status)
    .toBe('succeeded');
  await task(s, 'after-restart');
  expect(server.requests.map((r) => r.authorization)).toEqual([
    'Bearer fixture-model-key-1',
    'Bearer fixture-model-key-1',
    'Bearer fixture-model-key-2',
  ]);
  expect(server.requests.map((r) => r.body.model)).toEqual([
    'fixture-model-v1',
    'fixture-model-v1',
    'fixture-model-v2',
  ]);
});
