import { afterEach, expect, test } from 'vitest';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../apps/server/src/app.js';
import {
  emptyUsage,
  type AgentRuntime,
  type ManagementState,
} from '../../packages/core/src/index.js';
import { SqlitePlatformStore, loadConfiguration } from '../../packages/infrastructure/src/index.js';
import {
  configurationDatabase,
  configurationRows,
  rejectConfigurationWrites,
} from '../fixtures/configuration.js';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const revisions = (state: ManagementState) => ({
  workers: state.workers.revision,
  skills: state.skills.revision,
  mcp: state.mcp.revision,
});
const runtime: AgentRuntime = {
  async execute(plan) {
    return { output: plan.snapshot.worker.name, usage: emptyUsage() };
  },
};
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'configuration-database-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const loaded = await loadConfiguration(resolve('.'), { AGENT_DEMO_MODE: 'true' });
  const worker = {
    ...loaded.workerSources[0]!,
    skillIds: [],
    mcpServerIds: [],
    toolIds: ['load_skill', 'read_skill_resource', 'read_file'],
  };
  const state: ManagementState = {
    workers: { revision: 8, entries: [worker] },
    skills: { revision: 5, entries: [{ ...loaded.skillSources[0]!, workerIds: [worker.id] }] },
    mcp: {
      revision: 6,
      entries: [
        {
          name: '已保存资料服务',
          config: { ...loaded.mcpServers[0]!, enabled: false },
          workerIds: [worker.id],
          configurationRevision: 4,
        },
      ],
      secrets: {},
    },
  };
  return { directory, loaded, state };
}
function open(
  directory: string,
  catalog: Awaited<ReturnType<typeof loadConfiguration>>['catalog'],
) {
  const platform = new SqlitePlatformStore(join(directory, 'platform.sqlite'));
  cleanup.push(async () => platform.close());
  return { platform, settings: platform.managementSettings(catalog) };
}

test('配置按实体、资源与绑定分别落表，事务往返保留修订、顺序、内容版本和凭证', async () => {
  const f = await fixture();
  f.state.mcp.entries.push({
    name: '私有服务',
    config: {
      id: 'private',
      transport: 'streamable-http',
      url: 'https://mcp.invalid',
      enabled: false,
      allowedTools: ['lookup'],
      bearerTokenRef: 'env:MCP_WEB_PRIVATE_TOKEN',
      timeoutMs: 2000,
    },
    workerIds: [],
    configurationRevision: 2,
  });
  f.state.mcp.secrets.private = 'fixture-import-token';
  const { settings } = open(f.directory, f.loaded.catalog);
  expect(await settings.load()).toBeNull();
  await settings.save(f.state);
  expect(await settings.load()).toEqual(f.state);
  const rows = configurationRows(f.directory);
  expect(rows.digital_workers).toEqual([
    expect.objectContaining({
      managed: 1,
      name: f.state.workers.entries[0]!.name,
      modelId: 'deepseek',
      status: 'active',
    }),
  ]);
  expect(rows.skill_resources).toHaveLength(
    Object.keys(f.state.skills.entries[0]!.resources).length,
  );
  expect(rows.worker_skills).toHaveLength(1);
  expect(rows.worker_mcp_servers).toHaveLength(1);
  expect(rows.mcp_allowed_tools).toHaveLength(2);
  expect(rows.mcp_credentials).toEqual([{ serverId: 'private', value: 'fixture-import-token' }]);
  expect(configurationDatabase(f.directory, (db) => db.pragma('foreign_key_check'))).toEqual([]);
  expect((await stat(join(f.directory, 'platform.sqlite'))).mode & 0o777).toBe(0o600);
});

test('统一 JSON 优先于旧分文件和缓存，迁入后不再读取或改写 JSON，历史和快照保持不变', async () => {
  const f = await fixture();
  f.state.workers.entries[0]!.name = '网页保存的分析师';
  const path = join(f.directory, 'management-settings.json');
  const original = JSON.stringify(f.state);
  await writeFile(path, original);
  await writeFile(join(f.directory, 'skill-settings.json'), 'broken legacy file');
  const options = {
    root: resolve('.'),
    dataDir: f.directory,
    env: { AGENT_DEMO_MODE: 'true' },
    runtime,
  };
  const first = await createApp(options);
  const config = first.workers.detail('requirements-analyst');
  expect(config.name).toBe('网页保存的分析师');
  expect(first.workers.list().revision).toBe(8);
  const task = await first.platform.createTask(
    { workerId: config.id, input: '保持历史' },
    crypto.randomUUID(),
  );
  await expect.poll(async () => (await first.platform.task(task.id)).run.status).toBe('succeeded');
  const snapshot = await first.platform.run(task.run.id);
  const { revision, ...fields } = config;
  await first.workers.save(
    { ...fields, name: '数据库中的新名称', expectedRevision: revision },
    config.id,
  );
  await first.app.close();
  expect(await readFile(path, 'utf8')).toBe(original);
  await writeFile(path, 'broken now-ignored JSON');
  const second = await createApp(options);
  cleanup.push(() => second.app.close());
  expect(second.workers.detail(config.id).name).toBe('数据库中的新名称');
  expect((await second.platform.task(task.id)).workerName).toBe('网页保存的分析师');
  expect(await second.platform.run(task.run.id)).toEqual(snapshot);
  expect(
    configurationDatabase(f.directory, (db) =>
      db.prepare('SELECT importSource FROM configuration_state').get(),
    ),
  ).toEqual({ importSource: 'management-settings.json' });
});

test('升级支持旧 Skill/MCP 分文件及凭证，原文件内容保留', async () => {
  const f = await fixture();
  f.state.mcp.secrets.reference = 'legacy-fixture-secret';
  const skills = JSON.stringify(f.state.skills),
    mcp = JSON.stringify(f.state.mcp);
  await writeFile(join(f.directory, 'skill-settings.json'), skills);
  await writeFile(join(f.directory, 'mcp-settings.json'), mcp);
  const services = await createApp({
    root: resolve('.'),
    dataDir: f.directory,
    env: { AGENT_DEMO_MODE: 'true' },
    runtime,
  });
  cleanup.push(() => services.app.close());
  expect(services.skills.list().revision).toBe(5);
  expect(services.mcp.list().items[0]!.hasManagedToken).toBe(true);
  expect(services.workers.detail('requirements-analyst').mcpServerIds).toEqual(['reference']);
  expect(await readFile(join(f.directory, 'skill-settings.json'), 'utf8')).toBe(skills);
  expect(await readFile(join(f.directory, 'mcp-settings.json'), 'utf8')).toBe(mcp);
  expect(
    configurationDatabase(f.directory, (db) =>
      db.prepare('SELECT importSource FROM configuration_state').get(),
    ),
  ).toEqual({ importSource: 'legacy-settings.json' });
});

test('首次导入中后段 SQL 失败回滚所有配置和初始化标记，可重试；外键拒绝未知绑定', async () => {
  const f = await fixture();
  const { settings } = open(f.directory, f.loaded.catalog);
  const initial = configurationRows(f.directory);
  const allow = rejectConfigurationWrites(f.directory, 'worker_mcp_servers');
  await expect(settings.save(f.state)).rejects.toMatchObject({
    code: 'MANAGEMENT_SETTINGS_SAVE_FAILED',
  });
  expect(configurationRows(f.directory)).toEqual(initial);
  expect(await settings.load()).toBeNull();
  allow();
  await settings.save(f.state);
  const before = configurationRows(f.directory);
  const invalid = structuredClone(f.state);
  invalid.workers.entries[0]!.name = '必须回滚';
  invalid.mcp.entries[0]!.workerIds = ['unknown-worker'];
  invalid.workers.revision++;
  await expect(settings.save(invalid, revisions(f.state))).rejects.toMatchObject({
    code: 'MANAGEMENT_SETTINGS_SAVE_FAILED',
  });
  expect(configurationRows(f.directory)).toEqual(before);
});

test('两个数据库连接的旧修订写入被拒绝，首次初始化竞争也不能覆盖先完成者', async () => {
  const f = await fixture();
  const first = open(f.directory, f.loaded.catalog).settings;
  const second = open(f.directory, f.loaded.catalog).settings;
  expect(await first.load()).toBeNull();
  expect(await second.load()).toBeNull();
  await first.save(f.state);
  await expect(second.save(f.state, revisions(f.state))).rejects.toMatchObject({
    code: 'CONFIGURATION_REVISION_CONFLICT',
    status: 409,
  });
  const stale = (await second.load())!;
  const updated = structuredClone(f.state);
  updated.workers.entries[0]!.name = '第一个连接已保存';
  updated.workers.revision++;
  await first.save(updated, revisions(f.state));
  const conflicting = structuredClone(stale);
  conflicting.workers.entries[0]!.name = '第二个连接旧草稿';
  conflicting.workers.revision++;
  await expect(second.save(conflicting, revisions(stale))).rejects.toMatchObject({
    code: 'CONFIGURATION_REVISION_CONFLICT',
  });
  expect((await second.load())!.workers.entries[0]!.name).toBe('第一个连接已保存');
});

test('空配置以初始化标记识别，重启不会重新导入内置数字人', async () => {
  const f = await fixture();
  const { platform, settings } = open(f.directory, f.loaded.catalog);
  await settings.save({
    workers: { revision: 1, entries: [] },
    skills: { revision: 1, entries: [] },
    mcp: { revision: 1, entries: [], secrets: {} },
  });
  platform.close();
  const services = await createApp({
    root: resolve('.'),
    dataDir: f.directory,
    env: { AGENT_DEMO_MODE: 'true' },
    runtime,
  });
  cleanup.push(() => services.app.close());
  expect(services.workers.list().items).toEqual([]);
  expect(services.skills.list().items).toEqual([]);
  expect(services.mcp.list().items).toEqual([]);
});

test('数据库技能内容与版本不一致时失败关闭，不回退到有效 JSON', async () => {
  const f = await fixture();
  const { platform, settings } = open(f.directory, f.loaded.catalog);
  await settings.save(f.state);
  await writeFile(join(f.directory, 'management-settings.json'), JSON.stringify(f.state));
  configurationDatabase(f.directory, (db) =>
    db.prepare('UPDATE skill_catalog SET version=? WHERE managed=1').run('corrupt-version'),
  );
  await expect(settings.load()).rejects.toMatchObject({ code: 'MANAGEMENT_SETTINGS_INVALID' });
  platform.close();
  await expect(
    createApp({
      root: resolve('.'),
      dataDir: f.directory,
      env: { AGENT_DEMO_MODE: 'true' },
      runtime,
    }),
  ).rejects.toMatchObject({ code: 'MANAGEMENT_SETTINGS_INVALID' });
});

test('新部署从预设初始化一次，不生成 JSON；缓存导入不会覆盖配置字段', async () => {
  const f = await fixture();
  const services = await createApp({
    root: resolve('.'),
    dataDir: f.directory,
    env: { AGENT_DEMO_MODE: 'true' },
    runtime,
  });
  cleanup.push(() => services.app.close());
  expect(services.workers.list().items.map((worker) => worker.id)).toEqual([
    'requirements-analyst',
  ]);
  await expect(stat(join(f.directory, 'management-settings.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
  expect(
    configurationDatabase(f.directory, (db) =>
      db.prepare('SELECT importSource FROM configuration_state').get(),
    ),
  ).toEqual({ importSource: 'yaml' });
  const current = services.workers.detail('requirements-analyst');
  const { revision, ...input } = current;
  await services.workers.save(
    { ...input, name: '数据库配置名称', expectedRevision: revision },
    current.id,
  );
  await services.store.importCatalog(f.loaded.catalog);
  expect(
    configurationDatabase(f.directory, (db) =>
      db.prepare('SELECT name FROM digital_workers WHERE managed=1').get(),
    ),
  ).toEqual({ name: '数据库配置名称' });
});
