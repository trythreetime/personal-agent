import { mkdir, readFile, writeFile, rename, rm, chmod } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { skillIdSchema, skillSourceSchema } from '@digital-worker/contracts';
import {
  PlatformError,
  type SkillSettingsState,
  type SkillSettingsStore,
} from '@digital-worker/core';

const schema = z
  .object({
    revision: z.number().int().nonnegative(),
    entries: z.array(skillSourceSchema.extend({ workerIds: z.array(skillIdSchema).max(100) })),
  })
  .strict();
export class LocalSkillSettingsStore implements SkillSettingsStore {
  constructor(private path: string) {}
  async load(): Promise<SkillSettingsState | null> {
    try {
      const state = schema.parse(JSON.parse(await readFile(this.path, 'utf8')));
      await chmod(this.path, 0o600);
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new PlatformError('SKILL_SETTINGS_INVALID', '本地技能配置无法读取，请检查配置文件');
    }
  }
  async save(state: SkillSettingsState) {
    const temporary = this.path + '.' + crypto.randomUUID() + '.tmp';
    await mkdir(dirname(this.path), { recursive: true });
    try {
      await writeFile(temporary, JSON.stringify(schema.parse(state), null, 2) + '\n', {
        mode: 0o600,
        flag: 'wx',
      });
      await rename(temporary, this.path);
    } catch {
      throw new PlatformError('SKILL_SETTINGS_SAVE_FAILED', '技能保存失败，原配置保持不变', 500);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
