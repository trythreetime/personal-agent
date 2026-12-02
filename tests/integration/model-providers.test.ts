import { afterEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/server/src/app.js';
import type { BootstrapOptions } from '../../apps/server/src/bootstrap/index.js';
import { emptyUsage, type AgentRuntime } from '../../packages/core/src/index.js';
import type {
  ModelProviderInput,
  ModelProviderDetailDto,
  ProviderModelDto,
} from '../../packages/contracts/src/index.js';
import { configurationDatabase } from '../fixtures/configuration.js';
import { modelServer } from '../fixtures/model-server.js';
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const runtime: AgentRuntime = {
  async execute(plan) {
    return { output: plan.model.model, usage: emptyUsage() };
  },
};
async function setup(options: Partial<BootstrapOptions> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'model-providers-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const args = {
    root: resolve('.'),
    dataDir: dir,
    env: { DEEPSEEK_API_KEY: 'environment-fixture-key' },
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
function input(patch: Partial<ModelProviderInput> = {}): ModelProviderInput {
  return {
    id: 'provider-one',
    name: '工作连接',
    provider: 'openai-compatible',
    protocol: 'chat_completions',
    baseURL: 'http://127.0.0.1:1/v1',
    enabled: true,
    credentialMode: 'managed',
    apiKey: 'provider-fixture-key-1',
    ...patch,
  };
}
function publicProvider(
  s: Setup,
  id = 'provider-one',
  patch: Partial<ModelProviderInput> = {},
): ModelProviderInput {
  const {
    revision,
    models,
    ready,
    hasManagedKey,
    modelCount,
    enabledModelCount,
    workerCount,
    ...value
  } = s.services.models.providerDetail(id);
  return { ...value, ...patch };
}
async function save(
  s: Setup,
  value = input(),
  update = false,
  revision = s.services.models.providers().revision,
) {
  return s.services.app.inject({
    method: update ? 'PUT' : 'POST',
    url: '/api/model-providers' + (update ? '/' + value.id : ''),
    payload: { ...value, expectedRevision: revision },
  });
}
async function importModels(s: Setup, id = 'provider-one', models = ['model-a', 'model-b']) {
  return s.services.app.inject({
    method: 'POST',
    url: `/api/model-providers/${id}/models/import`,
    payload: { models, expectedRevision: s.services.models.providers().revision },
  });
}
async function editModel(s: Setup, value: ProviderModelDto) {
  const { effectiveProtocol, ready, workerCount, ...config } = value;
  return s.services.app.inject({
    method: 'PUT',
    url: `/api/model-providers/${value.providerId}/models/${value.id}`,
    payload: { ...config, expectedRevision: s.services.models.providers().revision },
  });
}
async function bind(s: Setup, modelId: string) {
  const { revision, ...worker } = s.services.workers.detail('requirements-analyst');
  await s.services.workers.save({ ...worker, modelId, expectedRevision: revision }, worker.id);
}
async function task(s: Setup) {
  const result = await s.services.platform.createTask(
    { workerId: 'requirements-analyst', input: '运行' },
    crypto.randomUUID(),
  );
  await expect
    .poll(async () => (await s.services.platform.task(result.id)).run.status)
    .toBe('succeeded');
  return s.services.platform.task(result.id);
}
function rows(s: Setup) {
  return configurationDatabase(s.dir, (db) =>
    Object.fromEntries(
      [
        'model_configs',
        'model_settings',
        'model_credentials',
        'model_providers',
        'model_provider_models',
        'model_provider_credentials',
        'configuration_state',
      ].map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]),
    ),
  );
}

test('提供商先保存共享凭证，批量接入多个模型，默认协议/单独覆盖/启停/绑定和重启保持正确', async () => {
  const s = await setup();
  expect((await save(s)).statusCode).toBe(201);
  expect(s.services.models.providerDetail('provider-one')).toMatchObject({
    modelCount: 0,
    hasManagedKey: true,
  });
  expect(
    (await importModels(s, 'provider-one', ['model-a', 'model-b', 'model-a'])).statusCode,
  ).toBe(200);
  const detail = s.services.models.providerDetail('provider-one');
  expect(detail.models.map((model) => model.model)).toEqual(['model-a', 'model-b']);
  const revision = detail.revision;
  await importModels(s);
  expect(s.services.models.providers().revision).toBe(revision);
  const first = detail.models[0]!,
    second = detail.models[1]!;
  await bind(s, first.id);
  const old = await task(s),
    oldSnapshot = (await s.services.store.getRun(old.run.id))!.snapshot;
  expect(
    (
      await editModel(s, {
        ...second,
        protocol: 'chat_completions',
        enabled: false,
        maxOutputTokens: 8000,
        thinkingMode: 'enabled',
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await save(
        s,
        publicProvider(s, 'provider-one', {
          protocol: 'responses',
          apiKey: 'provider-fixture-key-2',
          baseURL: 'http://127.0.0.1:2/v1',
          enabled: false,
        }),
        true,
      )
    ).statusCode,
  ).toBe(200);
  const disabled = s.services.models.providerDetail('provider-one');
  expect(disabled.models[0]).toMatchObject({
    enabled: true,
    ready: false,
    effectiveProtocol: 'responses',
    workerCount: 1,
  });
  expect(disabled.models[1]).toMatchObject({
    enabled: false,
    protocol: 'chat_completions',
    effectiveProtocol: 'chat_completions',
    maxOutputTokens: 8000,
  });
  await expect(task(s)).rejects.toMatchObject({ code: 'WORKER_DISABLED' });
  await save(s, publicProvider(s, 'provider-one', { enabled: true }), true);
  const current = await task(s),
    snapshot = (await s.services.store.getRun(current.run.id))!.snapshot;
  expect(snapshot.model).toMatchObject({
    id: first.id,
    baseURL: 'http://127.0.0.1:2/v1',
    protocol: 'responses',
  });
  expect(snapshot.model.apiKeyRef).not.toBe(oldSnapshot.model.apiKeyRef);
  expect((await s.services.store.getRun(old.run.id))!.snapshot).toEqual(oldSnapshot);
  const state = await s.services.store.modelSettings().load();
  expect(state.secrets[oldSnapshot.model.apiKeyRef]?.value).toBe('provider-fixture-key-1');
  await s.restart();
  expect(s.services.models.providerDetail('provider-one').models.map((model) => model.id)).toEqual([
    first.id,
    second.id,
  ]);
  expect(s.services.models.providerDetail('provider-one').models[1]!.enabled).toBe(false);
  const dto =
    JSON.stringify(s.services.models.providers()) +
    JSON.stringify(s.services.models.providerDetail('provider-one'));
  expect(dto).not.toMatch(/provider-fixture-key|MODEL_WEB_|apiKeyRef/);
  expect(
    s.services.workers.options().models.find((model) => model.id === first.id)?.name,
  ).toContain('工作连接');
});

test('同一家提供商的多账号连接互相隔离，发现列表和连接测试复用当前共享凭证', async () => {
  const server = await modelServer();
  cleanup.push(server.close);
  const s = await setup();
  await save(s, input({ baseURL: server.url }));
  await save(
    s,
    input({
      id: 'provider-two',
      name: '其他账号',
      baseURL: server.url,
      apiKey: 'second-account-key',
    }),
  );
  await importModels(s, 'provider-one', ['fixture-model']);
  await importModels(s, 'provider-two', ['fixture-model']);
  const one = s.services.models.providerDetail('provider-one'),
    two = s.services.models.providerDetail('provider-two');
  expect(one.models[0]!.id).not.toBe(two.models[0]!.id);
  const before = rows(s);
  const discovery = await s.services.app.inject({
    method: 'POST',
    url: '/api/model-providers/discover',
    payload: { id: one.id, baseURL: one.baseURL, credentialMode: 'managed' },
  });
  expect(discovery.json()).toEqual({ items: ['fixture-model', 'fixture-reasoner'] });
  for (const provider of [one, two]) {
    const response = await s.services.app.inject({
      method: 'POST',
      url: `/api/model-providers/${provider.id}/models/${provider.models[0]!.id}/probe`,
    });
    expect(response.statusCode, response.body).toBe(200);
  }
  expect(server.requests.map((request) => request.authorization)).toEqual([
    'Bearer provider-fixture-key-1',
    'Bearer provider-fixture-key-1',
    'Bearer second-account-key',
  ]);
  expect(rows(s)).toEqual(before);
  expect((await s.services.store.resetStatistics()).tasks).toBe(0);
  await save(s, publicProvider(s, one.id, { clearApiKey: true }), true);
  expect(s.services.models.providerDetail(one.id).models[0]!.ready).toBe(false);
  expect(s.services.models.providerDetail(two.id).models[0]!.ready).toBe(true);
});

test('提供商及模型写入校验归属、重复、协议和修订，并发写入不覆盖且旧数字人表单冲突', async () => {
  const s = await setup();
  const revision = s.services.models.providers().revision;
  const results = await Promise.all([
    save(s, input(), false, revision),
    save(s, input(), false, revision),
  ]);
  expect(results.map((result) => result.statusCode).sort()).toEqual([201, 409]);
  const oldWorker = s.services.workers.detail('requirements-analyst');
  await importModels(s);
  const { revision: oldRevision, ...oldConfig } = oldWorker;
  await expect(
    s.services.workers.save({ ...oldConfig, expectedRevision: oldRevision }, oldWorker.id),
  ).rejects.toMatchObject({ code: 'WORKER_REVISION_CONFLICT' });
  const child = s.services.models.providerDetail('provider-one').models[0]!;
  const {
    revision: legacyRevision,
    ready: legacyReady,
    hasManagedKey: legacyKey,
    workerCount: legacyWorkers,
    ...legacy
  } = s.services.models.detail(child.id);
  const beforeLegacy = rows(s);
  const sharedWrite = await s.services.app.inject({
    method: 'PUT',
    url: '/api/models/' + child.id,
    payload: { ...legacy, expectedRevision: legacyRevision },
  });
  expect(sharedWrite.json().code).toBe('MODEL_PROVIDER_SHARED');
  expect(rows(s)).toEqual(beforeLegacy);

  expect((await editModel(s, { ...child, providerId: 'not-current-provider' })).statusCode).toBe(
    404,
  );
  const { effectiveProtocol, ready, workerCount, ...config } = child;
  const route = `/api/model-providers/provider-one/models/${child.id}`;
  const mismatch = await s.services.app.inject({
    method: 'PUT',
    url: route,
    payload: {
      ...config,
      providerId: 'other',
      expectedRevision: s.services.models.providers().revision,
    },
  });
  expect(mismatch.statusCode).toBe(409);
  const bad = await s.services.app.inject({
    method: 'POST',
    url: '/api/model-providers/provider-one/models',
    payload: {
      ...config,
      id: 'local-demo',
      expectedRevision: s.services.models.providers().revision,
    },
  });
  expect(bad.statusCode).toBe(409);
  expect((await editModel(s, { ...child, model: 'model-b' })).statusCode).toBe(409);
  const stale = await s.services.app.inject({
    method: 'POST',
    url: '/api/model-providers/provider-one/models/import',
    payload: { models: ['new'], expectedRevision: revision },
  });
  expect(stale.statusCode).toBe(409);
  const invalid = await save(
    s,
    input({ id: 'bad-provider', baseURL: 'https://user:secret@example.com/v1' }),
  );
  expect(invalid.statusCode).toBe(400);
  expect(
    (
      await s.services.app.inject({
        method: 'POST',
        url: '/api/model-providers/provider-one/models/import',
        payload: {
          models: Array.from({ length: 101 }, (_, i) => 'model-' + i),
          expectedRevision: s.services.models.providers().revision,
        },
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await s.services.app.inject({
        method: 'POST',
        url: '/api/model-providers',
        headers: { origin: 'https://untrusted.example' },
        payload: { ...input(), expectedRevision: revision },
      })
    ).statusCode,
  ).toBe(403);
});

test('提供商凭证或子模型 SQL 失败回滚整个目录及修订，不发布未保存配置', async () => {
  const s = await setup();
  const before = rows(s),
    list = s.services.models.providers();
  configurationDatabase(s.dir, (db) =>
    db.exec(
      "CREATE TRIGGER fail_provider BEFORE INSERT ON model_provider_credentials BEGIN SELECT RAISE(ABORT,'fixture'); END;",
    ),
  );
  try {
    expect((await save(s)).json().code).toBe('MODEL_SETTINGS_SAVE_FAILED');
  } finally {
    configurationDatabase(s.dir, (db) => db.exec('DROP TRIGGER fail_provider'));
  }
  expect(rows(s)).toEqual(before);
  expect(s.services.models.providers()).toEqual(list);
  await save(s);
  const saved = rows(s);
  configurationDatabase(s.dir, (db) =>
    db.exec(
      "CREATE TRIGGER fail_member BEFORE INSERT ON model_provider_models BEGIN SELECT RAISE(ABORT,'fixture'); END;",
    ),
  );
  try {
    expect((await importModels(s)).json().code).toBe('MODEL_SETTINGS_SAVE_FAILED');
  } finally {
    configurationDatabase(s.dir, (db) => db.exec('DROP TRIGGER fail_member'));
  }
  expect(rows(s)).toEqual(saved);
  expect(s.services.models.providerDetail('provider-one').models).toEqual([]);
  await s.restart();
  expect(rows(s)).toEqual(saved);
});

test('0006 数据库迁移按相同连接合并，保留模型 ID、绑定、协议覆盖、禁用状态及旧凭证', async () => {
  const s = await setup();
  const original = s.services.models.detail('deepseek');
  await save(s);
  await importModels(s, 'provider-one', ['old-managed-model']);
  const managed = s.services.models.providerDetail('provider-one').models[0]!;
  await bind(s, managed.id);
  const old = await task(s);
  const oldSnapshot = (await s.services.store.getRun(old.run.id))!.snapshot;
  await s.services.app.close();
  configurationDatabase(s.dir, (db) => {
    const deepseek = JSON.parse(
      (db.prepare('SELECT data FROM model_configs WHERE id=?').get('deepseek') as { data: string })
        .data,
    );
    db.prepare('INSERT INTO model_configs(id,data,managed) VALUES(?,?,1)').run(
      'legacy-reasoner',
      JSON.stringify({
        ...deepseek,
        id: 'legacy-reasoner',
        name: '旧推理模型',
        model: 'reasoner',
        protocol: 'responses',
        enabled: false,
      }),
    );
    // This credential predates the provider layer; migrate it back to the v6 table shape.
    for (const row of db
      .prepare('SELECT ref,value FROM model_provider_credentials')
      .all() as Array<{ ref: string; value: string }>)
      db.prepare('INSERT INTO model_credentials(ref,modelId,value) VALUES(?,?,?)').run(
        row.ref,
        managed.id,
        row.value,
      );
    db.exec(
      'DROP TABLE model_provider_credentials; DROP TABLE model_provider_models; DROP TABLE model_providers;',
    );
    db.prepare('DELETE FROM _migrations WHERE id=?').run('0007');
  });
  await s.restart();
  const provider = s.services.models.providerDetail('deepseek');
  expect(provider.models.map((model) => model.id)).toEqual(['deepseek', 'legacy-reasoner']);
  expect(provider.models[1]).toMatchObject({
    protocol: 'responses',
    enabled: false,
    effectiveProtocol: 'responses',
  });
  expect(s.services.models.detail('deepseek').model).toBe(original.model);
  expect(s.services.workers.detail('requirements-analyst').modelId).toBe(managed.id);
  expect((await s.services.store.getRun(old.run.id))!.snapshot).toEqual(oldSnapshot);
  expect((await task(s)).run.output).toBe('old-managed-model');
  const migrated = s.services.models.providers();
  await s.restart();
  expect(s.services.models.providers()).toEqual(migrated);
});

test('提供商及新增模型在出厂重置和历史备份恢复时保留，历史任务仍可读取', async () => {
  const s = await setup();
  await save(s);
  await importModels(s);
  const first = s.services.models.providerDetail('provider-one').models[0]!;
  await bind(s, first.id);
  const old = await task(s);
  const p = await s.services.factoryReset.preview();
  const { sessions, tasks, uploads } = p.current;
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
  await save(
    s,
    publicProvider(s, 'provider-one', { name: '当前提供商', apiKey: 'current-provider-key' }),
    true,
  );
  await importModels(s, 'provider-one', ['post-backup-model']);
  const current = s.services.models.providerDetail('provider-one');
  const preview = await s.services.backupRestore.preview(reset.json().backupId);
  const restored = await s.services.app.inject({
    method: 'POST',
    url: '/api/system/restore-backup',
    payload: {
      backupId: reset.json().backupId,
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
  const restoredCurrent = {
    ...current,
    workerCount: 1,
    models: current.models.map((model) => ({
      ...model,
      workerCount: model.id === first.id ? 1 : 0,
    })),
  };
  expect(s.services.models.providerDetail('provider-one')).toEqual(restoredCurrent);
  expect((await s.services.store.getRun(old.run.id))!.output).toBe('model-a');
  await s.restart();
  expect(s.services.models.providerDetail('provider-one')).toEqual(restoredCurrent);
});

test('提供商共享密钥轮换后重启，活动与排队任务保留旧凭证，新任务使用新凭证', async () => {
  let enter!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
      enter = resolve;
    }),
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  const server = await modelServer({
    async beforeReply(_body, index) {
      if (index === 1) {
        enter();
        await gate;
      }
    },
  });
  cleanup.push(server.close);
  const s = await setup({ runtime: undefined });
  await save(s, input({ baseURL: server.url }));
  await importModels(s, 'provider-one', ['fixture-model']);
  const modelId = s.services.models.providerDetail('provider-one').models[0]!.id;
  await bind(s, modelId);
  await s.services.platform.createTask(
    { workerId: 'requirements-analyst', input: 'active' },
    crypto.randomUUID(),
  );
  await started;
  const queued = await s.services.platform.createTask(
    { workerId: 'requirements-analyst', input: 'queued' },
    crypto.randomUUID(),
  );
  try {
    await save(s, publicProvider(s, 'provider-one', { apiKey: 'provider-fixture-key-2' }), true);
    await s.restart();
  } finally {
    release();
  }
  await expect
    .poll(async () => (await s.services.platform.task(queued.id)).run.status)
    .toBe('succeeded');
  await task(s);
  expect(server.requests.map((request) => request.authorization)).toEqual([
    'Bearer provider-fixture-key-1',
    'Bearer provider-fixture-key-1',
    'Bearer provider-fixture-key-2',
  ]);
});

test('数字人模型选项明确提供商、原始模型名和别名，新旧模型一致且不泄漏连接或凭证', async () => {
  const s = await setup();
  const legacy = s.services.models.detail('deepseek');
  const originalWorker = s.services.workers.detail('requirements-analyst');
  const beforeRead = rows(s);
  const response = await s.services.app.inject('/api/worker-options');
  expect(response.statusCode).toBe(200);
  expect(
    response.json().models.find((model: { id: string }) => model.id === 'deepseek'),
  ).toMatchObject({
    id: 'deepseek',
    providerId: 'deepseek',
    providerName: 'DeepSeek',
    model: legacy.model,
    displayName: 'DeepSeek',
    ready: true,
    unavailableReason: null,
  });
  expect((await s.services.app.inject('/api/workers')).json().items[0].modelName).toContain(
    legacy.model,
  );
  expect(
    (await s.services.app.inject('/api/workers/requirements-analyst')).json().modelName,
  ).toContain(legacy.model);
  expect(s.services.workers.detail('requirements-analyst')).toEqual(originalWorker);
  expect(rows(s)).toEqual(beforeRead);
  await save(s);
  await importModels(s, 'provider-one', ['same-model']);
  await save(s, input({ id: 'provider-two', name: '另一账号', apiKey: 'another-fixture-key' }));
  await importModels(s, 'provider-two', ['same-model']);
  const one = s.services.models.providerDetail('provider-one').models[0]!,
    two = s.services.models.providerDetail('provider-two').models[0]!;
  await editModel(s, { ...two, name: '自定义模型别名' });
  const choices = s.services.workers
    .options()
    .models.filter((model) => model.model === 'same-model');
  expect(
    choices.map((model) => [model.id, model.providerId, model.providerName, model.displayName]),
  ).toEqual([
    [one.id, 'provider-one', '工作连接', 'same-model'],
    [two.id, 'provider-two', '另一账号', '自定义模型别名'],
  ]);
  await save(s, publicProvider(s, 'provider-one', { enabled: false }), true);
  await editModel(s, { ...two, enabled: false });
  expect(
    s.services.workers.options().models.find((model) => model.id === one.id)?.unavailableReason,
  ).toBe('provider_disabled');
  expect(
    s.services.workers.options().models.find((model) => model.id === two.id)?.unavailableReason,
  ).toBe('model_disabled');
  await editModel(s, { ...two, enabled: true });
  await save(s, publicProvider(s, 'provider-two', { clearApiKey: true }), true);
  expect(
    s.services.workers.options().models.find((model) => model.id === two.id)?.unavailableReason,
  ).toBe('credentials_missing');
  const safe = await s.services.app.inject('/api/worker-options');
  expect(safe.body).not.toMatch(
    /apiKey|MODEL_WEB_|baseURL|127\.0\.0\.1|provider-fixture-key|another-fixture-key|environment-fixture-key/,
  );
  await s.restart();
  expect(
    s.services.workers.options().models.find((model) => model.id === 'deepseek'),
  ).toMatchObject({ providerId: 'deepseek', model: legacy.model });
  expect(s.services.workers.detail('requirements-analyst').modelId).toBe(originalWorker.modelId);
});

test.each(['chat_completions', 'responses'] as const)(
  '长提供商及模型名称可用 %s 测试已保存连接，不重新套用单模型草稿名称上限',
  async (protocol) => {
    const server = await modelServer();
    cleanup.push(server.close);
    const s = await setup();
    await save(s, input({ name: '提供商'.repeat(33), baseURL: server.url, protocol }));
    await importModels(s, 'provider-one', ['fixture-model']);
    const child = s.services.models.providerDetail('provider-one').models[0]!;
    expect((await editModel(s, { ...child, name: '模型'.repeat(50) })).statusCode).toBe(200);
    const before = rows(s);
    const result = await s.services.app.inject({
      method: 'POST',
      url: `/api/model-providers/provider-one/models/${child.id}/probe`,
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]!.body.model).toBe('fixture-model');
    expect(server.requests[0]!.path).toBe(
      protocol === 'responses' ? '/v1/responses' : '/v1/chat/completions',
    );
    expect(rows(s)).toEqual(before);
    expect((await s.services.store.resetStatistics()).tasks).toBe(0);
  },
);

test('新执行事件与已删除数字人详情显示具体模型，提供商改名不改历史事件或任务快照', async () => {
  const s = await setup();
  const original = s.services.models.detail('deepseek');
  const old = await task(s);
  const snapshot = (await s.services.store.getRun(old.run.id))!.snapshot;
  const events = await s.services.store.events(old.run.id, 0, 1000);
  expect(events.find((event) => event.type === 'run.started')).toMatchObject({
    payload: { modelName: original.name + ' / ' + original.model },
  });
  await save(s, publicProvider(s, 'deepseek', { name: '新提供商名称' }), true);
  expect((await s.services.store.getRun(old.run.id))!.snapshot).toEqual(snapshot);
  expect(await s.services.store.events(old.run.id, 0, 1000)).toEqual(events);
  const worker = s.services.workers.detail('requirements-analyst');
  await s.services.workers.remove(worker.id, worker.revision);
  const archived = await s.services.app.inject('/api/workers/' + worker.id);
  expect(archived.statusCode).toBe(200);
  expect(archived.json().modelName).toContain(original.model);
  expect(archived.json().archived).toBe(true);
});
