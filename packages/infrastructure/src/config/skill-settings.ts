import { readFile, chmod } from 'node:fs/promises';
import { z } from 'zod';
import { skillIdSchema, skillSourceSchema } from '@digital-worker/contracts';
import { PlatformError, type SkillSettingsState } from '@digital-worker/core';

export const skillSettingsSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    entries: z.array(skillSourceSchema.extend({ workerIds: z.array(skillIdSchema).max(100) })),
  })
  .strict();
export class LegacySkillSettingsLoader {
  constructor(private path: string) {}
  async load(): Promise<SkillSettingsState | null> {
    try {
      const state = skillSettingsSchema.parse(JSON.parse(await readFile(this.path, 'utf8')));
      await chmod(this.path, 0o600);
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new PlatformError('SKILL_SETTINGS_INVALID', '本地技能配置无法读取，请检查配置文件');
    }
  }
}
