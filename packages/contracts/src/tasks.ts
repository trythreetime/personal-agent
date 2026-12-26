import { z } from 'zod';
import { runDtoSchema, runStatusSchema } from './runs.js';
import { uploadDtoSchema } from './uploads.js';
export const createTaskSchema = z
  .object({
    workerId: z.string().min(1),
    input: z.string().trim().min(1).max(10_000),
    uploadId: z.string().uuid().optional(),
    sessionId: z.string().uuid().optional(),
  })
  .strict();
export type CreateTask = z.infer<typeof createTaskSchema>;
export const taskDtoSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  workerId: z.string(),
  workerName: z.string(),
  input: z.string(),
  createdAt: z.string(),
  upload: uploadDtoSchema.nullable(),
  run: runDtoSchema,
});
export type TaskDto = z.infer<typeof taskDtoSchema>;

export const taskQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
    workerId: z.string().min(1).optional(),
    sessionId: z.string().uuid().optional(),
    q: z.string().trim().max(200).optional(),
    status: runStatusSchema.optional(),
    from: z.iso
      .datetime()
      .transform((value) => new Date(value).toISOString())
      .optional(),
    to: z.iso
      .datetime()
      .transform((value) => new Date(value).toISOString())
      .optional(),
    focusTaskId: z.string().uuid().optional(),
  })
  .refine((query) => !query.from || !query.to || query.from < query.to)
  .refine(
    (query) =>
      !query.focusTaskId ||
      (query.sessionId && !query.offset && !query.status && !query.q && !query.from && !query.to),
  );
export type TaskFilters = Omit<
  z.infer<typeof taskQuerySchema>,
  'limit' | 'offset' | 'workerId' | 'sessionId'
>;
export const taskListItemSchema = taskDtoSchema.extend({ readOnly: z.boolean() });
export type TaskListItem = z.infer<typeof taskListItemSchema>;
export interface TaskPage {
  items: TaskListItem[];
  total: number;
  offset: number;
}
export interface HistoryWorker {
  id: string;
  name: string;
}
