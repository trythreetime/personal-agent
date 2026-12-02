import { OpenAIAgentRuntime } from '../runner/index.js';
import {
  PlatformError,
  type CredentialResolver,
  type ModelConnectionTester,
  type ExecutionPlan,
} from '@digital-worker/core';
export class OpenAIModelTester implements ModelConnectionTester {
  constructor(private credentials: CredentialResolver) {}
  async test(
    model: Parameters<ModelConnectionTester['test']>[0],
    draftKey: string | undefined,
    signal: AbortSignal,
  ) {
    const credentials: CredentialResolver = {
      available: (ref) =>
        (ref === model.apiKeyRef && Boolean(draftKey)) || this.credentials.available(ref),
      resolve: (ref) =>
        ref === model.apiKeyRef && draftKey ? draftKey : this.credentials.resolve(ref),
    };
    const runtime = new OpenAIAgentRuntime(credentials),
      id = crypto.randomUUID();
    const worker = {
      id: 'model-probe',
      name: '模型连接测试',
      role: '连接测试',
      description: '',
      instructions: 'Reply with OK.',
      modelId: model.id,
      skillIds: [],
      toolIds: [],
      mcpServerIds: [],
      permissionPolicyId: 'model-probe',
      status: 'active' as const,
    };
    const tested = model;
    const plan: ExecutionPlan = {
      taskId: id,
      runId: id,
      workerId: worker.id,
      fileId: null,
      fileName: null,
      input: 'Reply with OK.',
      history: [],
      instructions: worker.instructions,
      model: tested,
      limits: { maxTurns: 1, timeoutMs: 20_000 },
      snapshot: {
        worker,
        model: tested,
        policy: {
          id: 'model-probe',
          allowedToolIds: [],
          readTaskFile: false,
          readSkillResources: false,
        },
        skills: [],
      },
    };
    const started = Date.now();
    try {
      await runtime.execute(plan, [], async () => {}, signal);
      return { latencyMs: Date.now() - started };
    } catch (error) {
      if (signal.aborted)
        throw new PlatformError('MODEL_CONNECTION_TIMEOUT', '模型连接测试已取消或超时');
      throw error;
    }
  }
}
