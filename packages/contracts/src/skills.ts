import { z } from 'zod';

export const skillIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
export const skillResourcePathSchema = z
  .string()
  .max(240)
  .refine(
    (path) =>
      /^(references|assets)\/(?:[^/\\\x00-\x1f\x7f]+\/)*[^/\\\x00-\x1f\x7f]+\.(md|txt|json|yaml|yml|csv)$/i.test(
        path,
      ) && path.split('/').every((part) => part !== '.' && part !== '..' && part === part.trim()),
    '引用资源必须是 references 或 assets 内的文本相对路径',
  );
export const skillSourceSchema = z
  .object({
    document: z.string().min(1).max(2_097_152),
    resources: z
      .record(skillResourcePathSchema, z.string().max(2_097_152))
      .refine((value) => Object.keys(value).length <= 64, '引用资源最多 64 个'),
  })
  .strict();
export const skillWriteSchema = skillSourceSchema.extend({
  workerIds: z.array(skillIdSchema).max(100),
  expectedRevision: z.number().int().nonnegative(),
});
export type SkillSource = z.infer<typeof skillSourceSchema>;
export type SkillWrite = z.infer<typeof skillWriteSchema>;
export interface SkillSummaryDto {
  id: string;
  name: string;
  description: string;
  version: string;
  workerIds: string[];
  resourcePaths: string[];
}
export interface SkillListDto {
  revision: number;
  items: SkillSummaryDto[];
}
export interface SkillDetailDto extends SkillSource, SkillSummaryDto {
  revision: number;
}
