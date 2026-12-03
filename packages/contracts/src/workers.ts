import { z } from 'zod';
export const workerDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  role: z.string(),
  status: z.enum(['active', 'disabled']),
  skills: z.array(z.object({ id: z.string(), name: z.string(), description: z.string() })),
  tools: z.array(z.string()),
  modelName: z.string(),
  mode: z.enum(['live', 'demo']),
  ready: z.boolean(),
  unavailableReason: z.string().nullable(),
  archived: z.boolean().optional(),
});
export type WorkerDto = z.infer<typeof workerDtoSchema>;

export const workerIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
export const workerWriteSchema = z
  .object({
    id: workerIdSchema,
    name: z.string().trim().min(1).max(80),
    role: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(1000),
    instructions: z.string().trim().min(1).max(12000),
    modelId: workerIdSchema,
    permissionPolicyId: workerIdSchema,
    status: z.enum(['active', 'disabled']),
    skillIds: z.array(workerIdSchema).max(100),
    mcpServerIds: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,23}$/)).max(100),
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();
export type WorkerWrite = z.infer<typeof workerWriteSchema>;
export type WorkerConfigDto = Omit<WorkerWrite, 'expectedRevision'> & { revision: number };
export interface WorkerListDto {
  revision: number;
  items: WorkerDto[];
}
export interface WorkerOptionsDto {
  revision: number;
  models: Array<{
    id: string;
    name: string;
    enabled: boolean;
    ready: boolean;
    mode: 'demo' | 'live';
    model: string;
    displayName: string;
    providerId: string | null;
    providerName: string | null;
    unavailableReason: 'provider_disabled' | 'model_disabled' | 'credentials_missing' | null;
  }>;
  policies: Array<{
    id: string;
    name: string;
    toolIds: string[];
    readTaskFile: boolean;
    readSkillResources: boolean;
  }>;
  skills: Array<{ id: string; name: string; description: string }>;
  mcpServers: Array<{
    id: string;
    name: string;
    state: 'ready' | 'disabled' | 'error';
    toolNames: string[];
  }>;
}
