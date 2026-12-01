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
