import { z } from 'zod';
export const deleteRequestSchema = z
  .object({ expectedRevision: z.number().int().nonnegative() })
  .strict();
export interface WorkerDeletionPreview {
  id: string;
  name: string;
  revision: number;
  sessions: number;
  tasks: number;
  pendingTasks: number;
  skillBindings: number;
  mcpBindings: number;
}
export interface SkillDeletionPreview {
  id: string;
  name: string;
  revision: number;
  workers: Array<{ id: string; name: string }>;
  resourceCount: number;
}

export const modelDeletionRequestSchema = deleteRequestSchema.extend({
  expectedWorkerRevision: z.number().int().nonnegative(),
});
export type ModelDeletionRequest = z.infer<typeof modelDeletionRequestSchema>;
export interface ModelDeletionPreview {
  id: string;
  name: string;
  revision: number;
  workerRevision: number;
  modelCount: number;
  workers: Array<{ id: string; name: string; status: 'active' | 'disabled' }>;
  tasks: number;
  pendingTasks: number;
}
