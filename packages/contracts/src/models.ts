import { z } from 'zod';
export const modelIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
export const modelProbeSchema = z
  .object({
    id: modelIdSchema,
    name: z.string().trim().min(1).max(100),
    provider: z.enum(['openai', 'openai-compatible']),
    protocol: z.enum(['responses', 'chat_completions']),
    baseURL: z.url().refine((value) => {
      try {
        const url = new URL(value);
        return (
          ['http:', 'https:'].includes(url.protocol) &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash
        );
      } catch {
        return false;
      }
    }, '接口地址必须为不含凭证及查询参数的 HTTP(S) 地址'),
    model: z.string().trim().min(1).max(200),
    maxOutputTokens: z.number().int().min(1).max(131072),
    enabled: z.boolean(),
    thinkingMode: z.enum(['enabled', 'disabled']).optional(),
    credentialMode: z.enum(['environment', 'managed']),
    envKeyRef: z
      .string()
      .regex(/^env:[A-Z][A-Z0-9_]*$/)
      .refine((value) => !value.startsWith('env:MODEL_WEB_'))
      .optional(),
    apiKey: z.string().trim().min(1).max(8192).optional(),
    clearApiKey: z.boolean().optional(),
  })
  .strict()
  .superRefine(validateModelCredentials);
export const modelWriteSchema = modelProbeSchema.safeExtend({
  expectedRevision: z.number().int().nonnegative(),
});
export type ModelProbe = z.infer<typeof modelProbeSchema>;
export type ModelWrite = z.infer<typeof modelWriteSchema>;
export interface ModelDto extends Omit<ModelProbe, 'apiKey' | 'clearApiKey'> {
  ready: boolean;
  hasManagedKey: boolean;
  workerCount: number;
}
export interface ModelListDto {
  revision: number;
  items: ModelDto[];
}
export interface ModelDetailDto extends ModelDto {
  revision: number;
}
export interface ModelProbeResult {
  latencyMs: number;
}

function validateModelCredentials(
  value: {
    credentialMode: 'environment' | 'managed';
    envKeyRef?: string;
    apiKey?: string;
    clearApiKey?: boolean;
  },
  ctx: z.RefinementCtx,
) {
  if (
    value.credentialMode === 'environment' &&
    (!value.envKeyRef || value.apiKey || value.clearApiKey)
  )
    ctx.addIssue({ code: 'custom', message: '环境变量模式仅接受环境变量引用' });
  if (value.credentialMode === 'managed' && value.envKeyRef)
    ctx.addIssue({ code: 'custom', message: '平台保存模式不接受环境变量引用' });
  if (value.apiKey && value.clearApiKey)
    ctx.addIssue({ code: 'custom', message: '不能同时填写与清除凭证' });
}
export const modelDiscoverySchema = z
  .object({
    id: modelProbeSchema.shape.id,
    baseURL: modelProbeSchema.shape.baseURL,
    credentialMode: modelProbeSchema.shape.credentialMode,
    envKeyRef: modelProbeSchema.shape.envKeyRef,
    apiKey: modelProbeSchema.shape.apiKey,
    clearApiKey: modelProbeSchema.shape.clearApiKey,
  })
  .strict()
  .superRefine(validateModelCredentials);
export type ModelDiscovery = z.infer<typeof modelDiscoverySchema>;
export interface ModelDiscoveryResult {
  items: string[];
}

export const modelProviderSchema = z
  .object({
    id: modelIdSchema,
    name: modelProbeSchema.shape.name,
    provider: modelProbeSchema.shape.provider,
    protocol: modelProbeSchema.shape.protocol,
    baseURL: modelProbeSchema.shape.baseURL,
    enabled: z.boolean(),
    credentialMode: modelProbeSchema.shape.credentialMode,
    envKeyRef: modelProbeSchema.shape.envKeyRef,
    apiKey: modelProbeSchema.shape.apiKey,
    clearApiKey: modelProbeSchema.shape.clearApiKey,
  })
  .strict()
  .superRefine(validateModelCredentials);
export const modelProviderWriteSchema = modelProviderSchema.safeExtend({
  expectedRevision: z.number().int().nonnegative(),
});
export type ModelProviderInput = z.infer<typeof modelProviderSchema>;
export type ModelProviderWrite = z.infer<typeof modelProviderWriteSchema>;
export interface ModelProviderDto extends Omit<ModelProviderInput, 'apiKey' | 'clearApiKey'> {
  hasManagedKey: boolean;
  ready: boolean;
  modelCount: number;
  enabledModelCount: number;
  workerCount: number;
}
export interface ModelProviderListDto {
  revision: number;
  items: ModelProviderDto[];
}
export const providerModelConfigSchema = z
  .object({
    id: modelIdSchema,
    providerId: modelIdSchema,
    name: modelProbeSchema.shape.name,
    model: modelProbeSchema.shape.model,
    protocol: modelProbeSchema.shape.protocol.optional(),
    maxOutputTokens: modelProbeSchema.shape.maxOutputTokens,
    thinkingMode: modelProbeSchema.shape.thinkingMode,
    enabled: z.boolean(),
  })
  .strict();
export const providerModelWriteSchema = providerModelConfigSchema.extend({
  expectedRevision: z.number().int().nonnegative(),
});
export type ProviderModelConfig = z.infer<typeof providerModelConfigSchema>;
export type ProviderModelWrite = z.infer<typeof providerModelWriteSchema>;
export interface ProviderModelDto extends ProviderModelConfig {
  effectiveProtocol: ModelProbe['protocol'];
  ready: boolean;
  workerCount: number;
}
export interface ModelProviderDetailDto extends ModelProviderDto {
  revision: number;
  models: ProviderModelDto[];
}
export const providerModelImportSchema = z
  .object({
    models: z.array(modelProbeSchema.shape.model).min(1).max(100),
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();
export type ProviderModelImport = z.infer<typeof providerModelImportSchema>;
