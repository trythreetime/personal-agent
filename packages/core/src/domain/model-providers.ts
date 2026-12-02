import { z } from 'zod';
import { modelProviderSchema, type ProviderModelConfig } from '@digital-worker/contracts';
import { modelConfigSchema, type ModelConfig } from './index.js';
export const modelProviderConfigSchema = z.object({
  id: modelProviderSchema.shape.id,
  name: modelProviderSchema.shape.name,
  provider: modelProviderSchema.shape.provider,
  protocol: modelProviderSchema.shape.protocol,
  baseURL: modelProviderSchema.shape.baseURL,
  enabled: z.boolean(),
  apiKeyRef: modelConfigSchema.shape.apiKeyRef,
});
export type ModelProviderConfig = z.infer<typeof modelProviderConfigSchema>;
export function compileProviderModels(
  providers: ModelProviderConfig[],
  models: ProviderModelConfig[],
): ModelConfig[] {
  return models.map((model) => {
    const provider = providers.find((item) => item.id === model.providerId);
    if (!provider) throw new Error('Missing model provider');
    return modelConfigSchema.parse({
      ...model,
      name: model.name === provider.name ? model.name : provider.name + ' / ' + model.name,
      provider: provider.provider,
      protocol: model.protocol ?? provider.protocol,
      baseURL: provider.baseURL,
      apiKeyRef: provider.apiKeyRef,
      enabled: provider.enabled && model.enabled,
    });
  });
}
