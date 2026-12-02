import {
  PlatformError,
  type CredentialResolver,
  type ModelCredentials,
} from '@digital-worker/core';
export class ManagedModelCredentials implements ModelCredentials {
  private secrets = new Map<string, string>();
  constructor(private environment: CredentialResolver) {}
  publish(secrets: Parameters<ModelCredentials['publish']>[0]) {
    this.secrets = new Map(Object.entries(secrets).map(([ref, entry]) => [ref, entry.value]));
  }
  available(ref: string) {
    return ref.startsWith('env:MODEL_WEB_')
      ? Boolean(this.secrets.get(ref))
      : this.environment.available(ref);
  }
  resolve(ref: string) {
    if (ref.startsWith('env:MODEL_WEB_')) {
      const value = this.secrets.get(ref);
      if (!value) throw new PlatformError('MODEL_NOT_CONFIGURED', '模型凭证未配置');
      return value;
    }
    return this.environment.resolve(ref);
  }
}
