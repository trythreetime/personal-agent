import {
  PlatformError,
  type CredentialResolver,
  type ModelCatalogReader,
} from '@digital-worker/core';

export class HttpModelCatalogReader implements ModelCatalogReader {
  constructor(private credentials: CredentialResolver) {}

  async list(
    connection: Parameters<ModelCatalogReader['list']>[0],
    draftKey: string | undefined,
    signal: AbortSignal,
  ) {
    const key = draftKey ?? this.credentials.resolve(connection.apiKeyRef);
    const response = await fetch(connection.baseURL.replace(/\/+$/, '') + '/models', {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403)
        throw new PlatformError('MODEL_AUTH_FAILED', '模型接口鉴权失败，请检查凭证');
      throw new PlatformError(
        'MODEL_DISCOVERY_UNAVAILABLE',
        '接口暂不可用或不支持获取模型列表，请手动填写模型名称',
      );
    }
    // Bound untrusted provider responses and return only model identifiers.
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Missing model list');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 1_048_576) throw new Error('Model list too large');
        chunks.push(chunk.value);
      }
    } finally {
      await reader.cancel();
    }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const data = body && typeof body === 'object' && 'data' in body ? body.data : undefined;
    if (!Array.isArray(data) || data.length > 5000) throw new Error('Invalid model list');
    const ids = data.map((item: unknown) => {
      if (
        !item ||
        typeof item !== 'object' ||
        !('id' in item) ||
        typeof item.id !== 'string' ||
        !item.id.trim() ||
        item.id.length > 200
      )
        throw new Error('Invalid model identifier');
      return item.id.trim();
    });
    return { items: [...new Set(ids)].sort() };
  }
}
