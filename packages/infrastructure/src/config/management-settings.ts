import { readFile, chmod } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { PlatformError, workerConfigSchema, type ManagementState } from '@digital-worker/core';
import { LegacyMcpSettingsLoader, mcpSettingsSchema } from './mcp-settings.js';
import { LegacySkillSettingsLoader, skillSettingsSchema } from './skill-settings.js';

export const managementStateSchema = z
  .object({
    workers: z
      .object({ revision: z.number().int().nonnegative(), entries: z.array(workerConfigSchema) })
      .strict(),
    skills: skillSettingsSchema,
    mcp: mcpSettingsSchema,
  })
  .strict()
  .refine(
    (state) =>
      new Set(state.workers.entries.map((entry) => entry.id)).size === state.workers.entries.length,
    '数字人 ID 重复',
  )
  .refine(
    (state) =>
      new Set(state.mcp.entries.map((entry) => entry.config.id)).size === state.mcp.entries.length,
    'MCP ID 重复',
  );
export class LegacyManagementSettingsLoader {
  source = 'yaml';
  constructor(private path: string) {}
  async load(seed: ManagementState): Promise<ManagementState> {
    try {
      const state = managementStateSchema.parse(JSON.parse(await readFile(this.path, 'utf8')));
      await chmod(this.path, 0o600);
      this.source = 'management-settings.json';
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new PlatformError('MANAGEMENT_SETTINGS_INVALID', '平台配置无法读取，请检查配置文件');
    }
    // Import old files only when the unified settings file does not exist.
    // Leave the originals intact; never silently fall back after a corrupt new file.
    const skills = await new LegacySkillSettingsLoader(
      join(dirname(this.path), 'skill-settings.json'),
    ).load();
    const mcp = await new LegacyMcpSettingsLoader(
      join(dirname(this.path), 'mcp-settings.json'),
    ).load();
    if (skills || mcp) this.source = 'legacy-settings.json';
    return {
      workers: seed.workers,
      skills: skills ?? seed.skills,
      mcp: mcp ?? seed.mcp,
    };
  }
}
