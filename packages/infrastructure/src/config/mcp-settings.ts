import { readFile, chmod } from 'node:fs/promises';
import { z } from 'zod';
import { mcpServerConfigSchema } from '@digital-worker/contracts';
import { PlatformError, type McpSettingsState } from '@digital-worker/core';
export const mcpSettingsSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    entries: z.array(
      z
        .object({
          name: z.string().min(1).max(80),
          config: mcpServerConfigSchema,
          workerIds: z.array(z.string()),
          configurationRevision: z.number().int().nonnegative().default(0),
        })
        .strict(),
    ),
    secrets: z.record(z.string(), z.string()),
  })
  .strict();
export class LegacyMcpSettingsLoader {
  constructor(private path: string) {}
  async load(): Promise<McpSettingsState | null> {
    try {
      const state = mcpSettingsSchema.parse(JSON.parse(await readFile(this.path, 'utf8')));
      if (new Set(state.entries.map((entry) => entry.config.id)).size !== state.entries.length)
        throw new Error('Duplicate service');
      await chmod(this.path, 0o600);
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new PlatformError('MCP_SETTINGS_INVALID', '本地 MCP 配置无法读取，请检查配置文件');
    }
  }
}
