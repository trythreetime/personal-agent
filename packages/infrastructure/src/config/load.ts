import { readFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import {
  workerConfigSchema,
  modelConfigSchema,
  policySchema,
  mcpServerConfigSchema,
  Registry,
  type Catalog,
  type Skill,
  type ManagementState,
  PlatformError,
} from '@digital-worker/core';
import type { SkillSource } from '@digital-worker/contracts';
import { LocalSkillCompiler } from './skills.js';
import { confined } from '../files/store.js';

const settingsSchema = z.object({
  maxTurns: z.number().int().min(1).max(30),
  timeoutMs: z.number().int().min(100).max(600_000),
  maxUploadBytes: z.number().int().min(1).max(2_097_152),
});
const yaml = async (path: string) => parse(await readFile(path, 'utf8'));
async function resources(root: string, relative = ''): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const e of await readdir(join(root, relative), { withFileTypes: true })) {
    const key = relative ? `${relative}/${e.name}` : e.name;
    if (e.isSymbolicLink()) throw new PlatformError('RESOURCE_FORBIDDEN', '技能资源不允许符号链接');
    if (e.isDirectory()) Object.assign(files, await resources(root, key));
    else if (/\.(md|txt|json|yaml|yml|csv)$/i.test(key)) {
      const text = await readFile(await confined(root, key), 'utf8');
      if (Buffer.byteLength(text) > 2_097_152)
        throw new PlatformError('SKILL_TOO_LARGE', '技能引用文件过大');
      files[key] = text;
    }
  }
  return files;
}
export async function loadConfiguration(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  savedPolicies?: Catalog['policies'],
) {
  const limits = settingsSchema.parse(await yaml(resolve(root, 'config/platform.yaml')));
  const models = z.array(modelConfigSchema).parse(await yaml(resolve(root, 'config/models.yaml')));
  for (const m of models) {
    if (m.id === 'deepseek') {
      m.model = env.DEEPSEEK_MODEL?.trim() || m.model;
      m.baseURL = env.DEEPSEEK_BASE_URL?.trim() || m.baseURL;
    }
    if (m.id === 'openai') m.model = env.OPENAI_MODEL?.trim() || m.model;
    modelConfigSchema.parse(m);
  }
  const policies =
    savedPolicies ??
    z.array(policySchema).parse(await yaml(resolve(root, 'config/permissions.yaml')));
  const workerRoot = resolve(root, 'resources/workers');
  const workers = [];
  for (const name of (await readdir(workerRoot)).filter((n) => /\.ya?ml$/.test(n)).sort())
    workers.push(workerConfigSchema.parse(await yaml(await confined(workerRoot, name))));
  const skillRoot = resolve(root, 'resources/skills');
  const skills: Skill[] = [];
  const skillSources: SkillSource[] = [];
  for (const e of (await readdir(skillRoot, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!e.isDirectory()) continue;
    const rootDir = await confined(skillRoot, e.name);
    const content = await readFile(await confined(rootDir, 'SKILL.md'), 'utf8');
    if (Buffer.byteLength(content) > 2_097_152)
      throw new PlatformError('SKILL_TOO_LARGE', '技能正文过大');
    const refs: Record<string, string> = {};
    for (const dir of ['references', 'assets']) {
      const exists = (await readdir(rootDir)).includes(dir);
      if (!exists) continue;
      const dirPath = await confined(rootDir, dir);
      for (const [key, value] of Object.entries(await resources(dirPath)))
        refs[`${dir}/${key}`] = value;
    }
    const source = { document: content, resources: refs };
    skillSources.push(source);
    skills.push(new LocalSkillCompiler().compile(source));
  }
  const workerSources = structuredClone(workers);
  if (env.AGENT_DEMO_MODE === 'true') {
    models.push({
      id: 'local-demo',
      name: '本地演示 · 无模型调用',
      provider: 'demo',
      protocol: 'chat_completions',
      baseURL: 'http://localhost',
      model: 'deterministic-demo',
      apiKeyRef: 'env:UNUSED_DEMO_KEY',
      enabled: true,
      maxOutputTokens: 4096,
    });
    for (const w of workers) w.modelId = 'local-demo';
  }
  new Registry(models);
  const catalog: Catalog = { models, workers, policies, skills };
  const mcpPath = resolve(root, 'config/mcp.yaml');
  const mcpServers = z.array(mcpServerConfigSchema).parse(
    await yaml(mcpPath).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    }),
  );
  new Registry(mcpServers);
  return { catalog, limits, mcpServers, skillSources, workerSources };
}
export function initialManagementState(
  loaded: Awaited<ReturnType<typeof loadConfiguration>>,
): ManagementState {
  return {
    workers: {
      revision: 0,
      entries: loaded.workerSources.map((worker) => ({
        ...worker,
        skillIds: [],
        mcpServerIds: [],
        toolIds: worker.toolIds.filter((id) => !id.startsWith('mcp_')),
      })),
    },
    skills: {
      revision: 0,
      entries: loaded.skillSources.map((source, i) => ({
        ...source,
        workerIds: loaded.catalog.workers
          .filter((worker) => worker.skillIds.includes(loaded.catalog.skills[i]!.id))
          .map((worker) => worker.id),
      })),
    },
    mcp: {
      revision: 0,
      secrets: {},
      entries: loaded.mcpServers.map((config) => ({
        config,
        name: config.id === 'reference' ? '内置资料服务' : config.id,
        workerIds: loaded.catalog.workers
          .filter((worker) => worker.mcpServerIds.includes(config.id))
          .map((worker) => worker.id),
      })),
    },
  };
}
