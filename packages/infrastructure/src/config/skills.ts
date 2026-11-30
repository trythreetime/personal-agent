import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { z } from 'zod';
import { skillIdSchema, skillSourceSchema, type SkillSource } from '@digital-worker/contracts';
import { PlatformError, type Skill, type SkillCompiler } from '@digital-worker/core';

export class LocalSkillCompiler implements SkillCompiler {
  compile(source: SkillSource): Skill {
    const input = skillSourceSchema.safeParse({
      document: source.document,
      resources: source.resources,
    });
    if (!input.success)
      throw new PlatformError('INVALID_SKILL', '技能正文、资源数量或相对路径格式无效');
    const { document, resources } = input.data;
    let bytes = 0;
    for (const text of [document, ...Object.values(resources)]) {
      const size = Buffer.byteLength(text, 'utf8');
      if (size > 2_097_152)
        throw new PlatformError('SKILL_TOO_LARGE', '技能正文或单个资源超过 2 MiB', 413);
      if (text.includes('\0'))
        throw new PlatformError('INVALID_SKILL', '技能仅支持不含空字节的文本');
      bytes += size;
    }
    if (bytes > 8_388_608)
      throw new PlatformError('SKILL_TOO_LARGE', '技能正文与资源总量超过 8 MiB', 413);
    const match = document.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
    if (!match || !match[2]?.trim())
      throw new PlatformError('INVALID_SKILL', 'SKILL.md 需要 YAML 元数据与非空正文');
    let meta;
    try {
      meta = z
        .object({
          name: skillIdSchema,
          displayName: z.string().trim().min(1).max(80).optional(),
          description: z.string().trim().min(1).max(2000),
        })
        .strict()
        .parse(parse(match[1]!));
    } catch {
      throw new PlatformError(
        'INVALID_SKILL',
        '技能元数据无效：需 name、description，可选 displayName',
      );
    }
    const sorted = Object.fromEntries(
      Object.entries(resources).sort(([a], [b]) => a.localeCompare(b, 'en')),
    );
    return {
      id: meta.name,
      name: meta.displayName ?? meta.name,
      description: meta.description,
      body: match[2]!.trim(),
      resources: sorted,
      version: createHash('sha256')
        .update(document + JSON.stringify(sorted))
        .digest('hex'),
    };
  }
}
