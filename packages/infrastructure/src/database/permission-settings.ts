import type Database from 'better-sqlite3';
import { permissionPolicySchema, type ManagedPermissionPolicy } from '@digital-worker/contracts';
import {
  PlatformError,
  type PermissionSettingsState,
  type PermissionSettingsStore,
} from '@digital-worker/core';

export class SqlitePermissionSettingsStore implements PermissionSettingsStore {
  constructor(private client: Database.Database) {}

  private revision() {
    return (
      this.client.prepare('SELECT revision FROM permission_settings WHERE id=1').get() as
        | { revision: number }
        | undefined
    )?.revision;
  }

  private upsert(entries: ManagedPermissionPolicy[]) {
    const insert = this.client.prepare(
      'INSERT INTO permission_policies(id,data,managed) VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET data=excluded.data,managed=1',
    );
    for (const policy of entries) insert.run(policy.id, JSON.stringify(policy));
  }

  load(): PermissionSettingsState | null {
    return this.client.transaction(() => {
      const revision = this.revision();
      if (revision === undefined) return null;
      const entries = this.client
        .prepare('SELECT data FROM permission_policies WHERE managed=1 ORDER BY rowid')
        .all() as Array<{ data: string }>;
      return {
        revision,
        entries: entries.map(({ data }) => permissionPolicySchema.parse(JSON.parse(data))),
      };
    })();
  }

  initialize(entries: ManagedPermissionPolicy[]) {
    return this.client
      .transaction(() => {
        const existing = this.load();
        if (existing) return existing;
        this.upsert(entries);
        this.client.prepare('INSERT INTO permission_settings(id,revision) VALUES(1,0)').run();
        return { revision: 0, entries };
      })
      .immediate();
  }

  async isRetired(id: string) {
    return Boolean(
      this.client.prepare('SELECT 1 FROM permission_policies WHERE id=? AND managed=0').get(id),
    );
  }

  async save(
    state: PermissionSettingsState,
    expectedRevision: number,
    expectedWorkerRevision: number,
    removedId?: string,
  ) {
    try {
      this.client
        .transaction(() => {
          const marker = this.client
            .prepare('SELECT workersRevision FROM configuration_state WHERE id=1')
            .get() as { workersRevision: number } | undefined;
          if (
            this.revision() !== expectedRevision ||
            marker?.workersRevision !== expectedWorkerRevision
          )
            throw new PlatformError(
              'POLICY_REVISION_CONFLICT',
              '策略或数字人配置已变化，请刷新后再操作',
              409,
            );
          this.upsert(state.entries);
          if (removedId)
            this.client
              .prepare('UPDATE permission_policies SET managed=0 WHERE id=?')
              .run(removedId);
          this.client
            .prepare('UPDATE permission_settings SET revision=? WHERE id=1')
            .run(state.revision);
          this.client
            .prepare('UPDATE configuration_state SET workersRevision=workersRevision+1 WHERE id=1')
            .run();
        })
        .immediate();
    } catch (error) {
      if (error instanceof PlatformError) throw error;
      throw new PlatformError('POLICY_SETTINGS_SAVE_FAILED', '策略保存失败，原配置已保留', 500);
    }
  }
}
