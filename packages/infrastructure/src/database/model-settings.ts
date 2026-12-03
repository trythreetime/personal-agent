import { providerModelConfigSchema } from '@digital-worker/contracts';
import type Database from 'better-sqlite3';
import {
  PlatformError,
  modelConfigSchema,
  modelProviderConfigSchema,
  type ModelSettingsState,
  type ModelSettingsStore,
  type ModelConfig,
  type ModelRemoval,
} from '@digital-worker/core';
export class SqliteModelSettingsStore implements ModelSettingsStore {
  constructor(private client: Database.Database) {}
  async initialize(seed: ModelConfig[]) {
    const marker = this.client.prepare('SELECT revision FROM model_settings WHERE id=1').get();
    if (!marker)
      this.client
        .transaction(() => {
          if (this.client.prepare('SELECT id FROM model_settings WHERE id=1').get()) return;
          const insert = this.client.prepare(
            'INSERT INTO model_configs(id,data,managed) VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET data=excluded.data,managed=1',
          );
          for (const model of seed) insert.run(model.id, JSON.stringify(model));
          this.client.prepare('INSERT INTO model_settings(id,revision) VALUES(1,0)').run();
        })
        .immediate();
    // Backfill connection ownership once; keep model IDs and historical credentials intact.
    this.client
      .transaction(() => {
        const providers = (
          this.client
            .prepare('SELECT data FROM model_providers WHERE deletedAt IS NULL ORDER BY rowid')
            .all() as Array<{
            data: string;
          }>
        ).map((row) => modelProviderConfigSchema.parse(JSON.parse(row.data)));
        const unbound = this.client
          .prepare(
            'SELECT m.data FROM model_configs m LEFT JOIN model_provider_models b ON b.modelId=m.id WHERE m.managed=1 AND m.deletedAt IS NULL AND b.modelId IS NULL ORDER BY m.rowid',
          )
          .all() as Array<{ data: string }>;
        for (const row of unbound) {
          const model = modelConfigSchema.parse(JSON.parse(row.data));
          let provider = providers.find(
            (item) =>
              item.baseURL === model.baseURL &&
              item.provider === model.provider &&
              item.apiKeyRef === model.apiKeyRef,
          );
          if (!provider) {
            provider = modelProviderConfigSchema.parse({
              id: model.id,
              name: model.name,
              provider: model.provider,
              baseURL: model.baseURL,
              protocol: model.protocol,
              apiKeyRef: model.apiKeyRef,
              enabled: true,
            });
            // Model-specific disabled state stays on the child, independently of the connection.
            this.client
              .prepare('INSERT INTO model_providers(id,data) VALUES(?,?)')
              .run(provider.id, JSON.stringify(provider));
            providers.push(provider);
          }
          const child = providerModelConfigSchema.parse({
            id: model.id,
            providerId: provider.id,
            name: model.name,
            model: model.model,
            enabled: model.enabled,
            maxOutputTokens: model.maxOutputTokens,
            thinkingMode: model.thinkingMode,
            ...(provider.protocol === model.protocol ? {} : { protocol: model.protocol }),
          });
          this.client
            .prepare('INSERT INTO model_provider_models(modelId,providerId,data) VALUES(?,?,?)')
            .run(child.id, child.providerId, JSON.stringify(child));
        }
      })
      .immediate();
    return this.load();
  }
  async load(): Promise<ModelSettingsState> {
    return this.client.transaction(() => {
      const marker = this.client.prepare('SELECT revision FROM model_settings WHERE id=1').get() as
        | { revision: number }
        | undefined;
      if (!marker) throw new PlatformError('MODEL_SETTINGS_INVALID', '模型目录尚未初始化');
      const entries = (
        this.client
          .prepare(
            'SELECT data FROM model_configs WHERE managed=1 AND deletedAt IS NULL ORDER BY rowid',
          )
          .all() as Array<{ data: string }>
      ).map((row) => modelConfigSchema.parse(JSON.parse(row.data)));
      const secrets = Object.fromEntries(
        (
          this.client.prepare('SELECT * FROM model_credentials').all() as Array<{
            ref: string;
            modelId: string;
            value: string;
          }>
        ).map((row) => [row.ref, { modelId: row.modelId, value: row.value }]),
      );
      const providers = (
        this.client
          .prepare('SELECT data FROM model_providers WHERE deletedAt IS NULL ORDER BY rowid')
          .all() as Array<{
          data: string;
        }>
      ).map((row) => modelProviderConfigSchema.parse(JSON.parse(row.data)));
      const providerModels = (
        this.client
          .prepare(
            `SELECT b.data FROM model_provider_models b
             JOIN model_configs m ON m.id=b.modelId
             JOIN model_providers p ON p.id=b.providerId
             WHERE m.managed=1 AND m.deletedAt IS NULL AND p.deletedAt IS NULL ORDER BY b.rowid`,
          )
          .all() as Array<{ data: string }>
      ).map((row) => providerModelConfigSchema.parse(JSON.parse(row.data)));
      const providerSecrets = Object.fromEntries(
        (
          this.client.prepare('SELECT * FROM model_provider_credentials').all() as Array<{
            ref: string;
            providerId: string;
            value: string;
          }>
        ).map((row) => [row.ref, { providerId: row.providerId, value: row.value }]),
      );
      return {
        revision: marker.revision,
        entries,
        providers,
        providerModels,
        archivedModels: (
          this.client
            .prepare('SELECT data FROM model_configs WHERE deletedAt IS NOT NULL')
            .all() as Array<{ data: string }>
        ).map(({ data }) => {
          const { id, name, model } = modelConfigSchema.parse(JSON.parse(data));
          return { id, name, model };
        }),
        archivedProviderIds: (
          this.client
            .prepare('SELECT id FROM model_providers WHERE deletedAt IS NOT NULL')
            .all() as Array<{ id: string }>
        ).map(({ id }) => id),
        secrets: { ...secrets, ...providerSecrets },
      };
    })();
  }
  async historyStats({ providerId, modelId }: ModelRemoval) {
    return this.client
      .prepare(
        `SELECT count(DISTINCT taskId) AS tasks,
              count(DISTINCT CASE WHEN status IN ('queued','running') THEN taskId END) AS pendingTasks
       FROM agent_runs
       WHERE json_extract(snapshot,'$.model.id') IN (
         SELECT modelId FROM model_provider_models WHERE providerId=? AND (? IS NULL OR modelId=?)
       )`,
      )
      .get(providerId, modelId ?? null, modelId ?? null) as { tasks: number; pendingTasks: number };
  }
  async save(
    state: ModelSettingsState,
    expectedRevision: number,
    expectedWorkerRevision: number,
    removal?: ModelRemoval,
  ) {
    try {
      this.client
        .transaction(() => {
          const revision = (
            this.client.prepare('SELECT revision FROM model_settings WHERE id=1').get() as {
              revision: number;
            }
          ).revision;
          const workerRevision = (
            this.client
              .prepare('SELECT workersRevision FROM configuration_state WHERE id=1')
              .get() as { workersRevision: number }
          ).workersRevision;
          if (revision !== expectedRevision || workerRevision !== expectedWorkerRevision)
            throw new PlatformError(
              'MODEL_REVISION_CONFLICT',
              '模型或数字人配置已变化，请重新打开编辑后保存',
              409,
            );
          const insert = this.client.prepare(
            'INSERT INTO model_configs(id,data,managed) VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET data=excluded.data,managed=1',
          );
          for (const model of state.entries) insert.run(model.id, JSON.stringify(model));
          for (const provider of state.providers)
            this.client
              .prepare(
                'INSERT INTO model_providers(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
              )
              .run(provider.id, JSON.stringify(provider));
          for (const model of state.providerModels)
            this.client
              .prepare(
                'INSERT INTO model_provider_models(modelId,providerId,data) VALUES(?,?,?) ON CONFLICT(modelId) DO UPDATE SET providerId=excluded.providerId,data=excluded.data',
              )
              .run(model.id, model.providerId, JSON.stringify(model));
          const keyInsert = this.client.prepare(
            'INSERT INTO model_credentials(ref,modelId,value) VALUES(?,?,?) ON CONFLICT(ref) DO NOTHING',
          );
          for (const [ref, entry] of Object.entries(state.secrets)) {
            if ('modelId' in entry) keyInsert.run(ref, entry.modelId, entry.value);
            else
              this.client
                .prepare(
                  'INSERT INTO model_provider_credentials(ref,providerId,value) VALUES(?,?,?) ON CONFLICT(ref) DO NOTHING',
                )
                .run(ref, entry.providerId, entry.value);
          }
          if (removal) {
            const now = new Date().toISOString();
            const result = removal.modelId
              ? this.client
                  .prepare(
                    `UPDATE model_configs SET managed=0,deletedAt=? WHERE id=? AND managed=1 AND deletedAt IS NULL
                     AND EXISTS (SELECT 1 FROM model_provider_models WHERE modelId=model_configs.id AND providerId=?)`,
                  )
                  .run(now, removal.modelId, removal.providerId)
              : this.client
                  .prepare(
                    'UPDATE model_providers SET deletedAt=? WHERE id=? AND deletedAt IS NULL',
                  )
                  .run(now, removal.providerId);
            if (result.changes !== 1)
              throw new PlatformError('MODEL_REVISION_CONFLICT', '模型目录已变化，请刷新范围', 409);
          }
          this.client
            .prepare('UPDATE model_settings SET revision=? WHERE id=1')
            .run(state.revision);
          this.client
            .prepare('UPDATE configuration_state SET workersRevision=workersRevision+1 WHERE id=1')
            .run();
        })
        .immediate();
    } catch (error) {
      if (error instanceof PlatformError) throw error;
      throw new PlatformError('MODEL_SETTINGS_SAVE_FAILED', '模型配置保存失败，原配置已保留', 500);
    }
  }
}
