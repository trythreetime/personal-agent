import { z } from 'zod';
import { deleteRequestSchema } from './deletions.js';
import { workerIdSchema } from './workers.js';

export const policyTools = [
  { id: 'load_skill', label: '读取技能正文', description: '读取数字人已绑定的技能说明。' },
  {
    id: 'read_skill_resource',
    label: '读取技能资料',
    description: '读取已绑定技能中的文本引用资料。',
  },
  { id: 'read_file', label: '读取任务文件', description: '读取当前任务绑定的会话文档。' },
] as const;
const policyToolIdSchema = z.enum(policyTools.map((tool) => tool.id));
export const permissionPolicySchema = z
  .strictObject({
    id: workerIdSchema,
    name: z.string().trim().min(1).max(80),
    allowedToolIds: z.array(policyToolIdSchema).max(policyTools.length),
    readTaskFile: z.boolean(),
    readSkillResources: z.boolean(),
  })
  .refine(
    (policy) =>
      new Set(policy.allowedToolIds).size === policy.allowedToolIds.length &&
      policy.readTaskFile === policy.allowedToolIds.includes('read_file') &&
      policy.readSkillResources === policy.allowedToolIds.includes('read_skill_resource'),
    '工具白名单与读取权限必须一致',
  );
export const permissionPolicyWriteSchema = permissionPolicySchema.safeExtend({
  expectedRevision: z.number().int().nonnegative(),
});
export const permissionPolicyDeleteSchema = deleteRequestSchema.extend({
  expectedWorkerRevision: z.number().int().nonnegative(),
});
export type ManagedPermissionPolicy = z.infer<typeof permissionPolicySchema>;
export type PermissionPolicyWrite = z.infer<typeof permissionPolicyWriteSchema>;
export type PermissionPolicyDelete = z.infer<typeof permissionPolicyDeleteSchema>;
export interface PermissionPolicyDto extends ManagedPermissionPolicy {
  builtIn: boolean;
  workers: Array<{ id: string; name: string; status: 'active' | 'disabled' }>;
}
export interface PermissionPolicyListDto {
  revision: number;
  workerRevision: number;
  items: PermissionPolicyDto[];
}
export interface PermissionPolicyDetailDto extends PermissionPolicyDto {
  revision: number;
  workerRevision: number;
}
