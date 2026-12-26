import { z } from 'zod';
import { runStatusSchema } from './runs.js';
import { workerIdSchema } from './workers.js';

export const sessionDtoSchema = z.object({
  id: z.string().uuid(),
  workerId: z.string(),
  title: z.string(),
  pinned: z.boolean(),
  deleted: z.boolean(),
  revision: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
  taskCount: z.number().int().nonnegative(),
  lastStatus: runStatusSchema,
});
export type SessionDto = z.infer<typeof sessionDtoSchema>;

export const sessionDeleteSchema = z
  .object({
    workerId: workerIdSchema,
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();
export const sessionUpdateSchema = sessionDeleteSchema
  .extend({
    title: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[^\x00-\x1f\x7f]+$/)
      .optional(),
    pinned: z.boolean().optional(),
  })
  .refine((change) => change.title !== undefined || change.pinned !== undefined);
export type SessionUpdate = z.infer<typeof sessionUpdateSchema>;
export type SessionDelete = z.infer<typeof sessionDeleteSchema>;
export interface SessionPage {
  items: SessionDto[];
  total: number;
}
