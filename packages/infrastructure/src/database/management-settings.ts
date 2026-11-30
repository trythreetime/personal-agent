import type Database from 'better-sqlite3';
import {
  PlatformError,
  type Catalog,
  type ManagementState,
  type ManagementStateStore,
  type ConfigurationRevisions,
} from '@digital-worker/core';
import { managementStateSchema } from '../config/management-settings.js';
import { LocalSkillCompiler } from '../config/skills.js';

type Row = Record<string, unknown>;
export class SqliteManagementSettingsStore implements ManagementStateStore {
  importSource = 'yaml';
  private initializationPending = true;
  constructor(
    private client: Database.Database,
    private catalog: Pick<Catalog, 'models' | 'policies'>,
  ) {}
  private rows(sql: string, ...args: unknown[]): Row[] {
    return this.client.prepare(sql).all(...args) as Row[];
  }
  async load(): Promise<ManagementState | null> {
    try {
      // A read transaction prevents mixed sections if another connection commits.
      const state = this.client.transaction(() => {
        const marker = this.client.prepare('SELECT * FROM configuration_state WHERE id=1').get() as
          | Row
          | undefined;
        if (!marker) return null;
        const workers = this.rows(
          'SELECT * FROM digital_workers WHERE managed=1 ORDER BY position,id',
        ).map((row) => ({
          id: row.id,
          name: row.name,
          role: row.role,
          description: row.description,
          instructions: row.instructions,
          modelId: row.modelId,
          permissionPolicyId: row.permissionPolicyId,
          status: row.status,
          toolIds: JSON.parse(String(row.builtinToolIds)),
          skillIds: [],
          mcpServerIds: [],
        }));
        const skills = this.rows(
          'SELECT * FROM skill_catalog WHERE managed=1 ORDER BY position,id',
        ).map((row) => {
          const source = {
            document: String(row.document),
            resources: Object.fromEntries(
              this.rows(
                'SELECT path,content FROM skill_resources WHERE skillId=? ORDER BY position,path',
                row.id,
              ).map((entry) => [String(entry.path), String(entry.content)]),
            ),
            workerIds: this.rows(
              'SELECT workerId FROM worker_skills WHERE skillId=? ORDER BY position,workerId',
              row.id,
            ).map((entry) => String(entry.workerId)),
          };
          const compiled = new LocalSkillCompiler().compile(source);
          if (
            compiled.id !== row.id ||
            compiled.name !== row.name ||
            compiled.description !== row.description ||
            compiled.version !== row.version
          )
            throw new Error('Skill metadata mismatch');
          return source;
        });
        const entries = this.rows('SELECT * FROM mcp_servers ORDER BY position,id').map((row) => ({
          name: row.name,
          configurationRevision: row.configurationRevision,
          config: {
            ...JSON.parse(String(row.connectionConfig)),
            id: row.id,
            transport: row.transport,
            enabled: Boolean(row.enabled),
            timeoutMs: row.timeoutMs,
            allowedTools: this.rows(
              'SELECT toolName FROM mcp_allowed_tools WHERE serverId=? ORDER BY position,toolName',
              row.id,
            ).map((entry) => entry.toolName),
          },
          workerIds: this.rows(
            'SELECT workerId FROM worker_mcp_servers WHERE serverId=? ORDER BY position,workerId',
            row.id,
          ).map((entry) => entry.workerId),
        }));
        return managementStateSchema.parse({
          workers: { revision: marker.workersRevision, entries: workers },
          skills: { revision: marker.skillsRevision, entries: skills },
          mcp: {
            revision: marker.mcpRevision,
            entries,
            secrets: Object.fromEntries(
              this.rows('SELECT serverId,value FROM mcp_credentials').map((row) => [
                String(row.serverId),
                row.value,
              ]),
            ),
          },
        });
      })();
      this.initializationPending = state === null;
      return state;
    } catch {
      throw new PlatformError('MANAGEMENT_SETTINGS_INVALID', '数据库配置无法读取，请检查数据库');
    }
  }
  async save(input: ManagementState, expected?: ConfigurationRevisions) {
    try {
      const state = managementStateSchema.parse(input);
      const compiled = state.skills.entries.map((entry) => new LocalSkillCompiler().compile(entry));
      this.client
        .transaction(() => {
          const previous = this.client
            .prepare('SELECT * FROM configuration_state WHERE id=1')
            .get() as Row | undefined;
          if (
            previous &&
            (this.initializationPending ||
              !expected ||
              previous.workersRevision !== expected.workers ||
              previous.skillsRevision !== expected.skills ||
              previous.mcpRevision !== expected.mcp)
          )
            throw new PlatformError(
              'CONFIGURATION_REVISION_CONFLICT',
              '配置已被其他服务实例更新，请重启当前服务后重试',
              409,
            );
          const now = new Date().toISOString();
          const insertModel = this.client.prepare(
            'INSERT INTO model_configs(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
          );
          for (const model of this.catalog.models) insertModel.run(model.id, JSON.stringify(model));
          const insertPolicy = this.client.prepare(
            'INSERT INTO permission_policies(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
          );
          for (const policy of this.catalog.policies)
            insertPolicy.run(policy.id, JSON.stringify(policy));

          // Never delete worker rows: historical sessions and tasks still reference them.
          this.client.prepare('UPDATE digital_workers SET managed=0 WHERE managed=1').run();
          const workerInsert = this.client
            .prepare(`INSERT INTO digital_workers(id,data,name,role,description,instructions,modelId,permissionPolicyId,status,builtinToolIds,position,createdAt,updatedAt,managed)
          VALUES(@id,@data,@name,@role,@description,@instructions,@modelId,@permissionPolicyId,@status,@builtinToolIds,@position,@now,@now,1)
          ON CONFLICT(id) DO UPDATE SET name=excluded.name,role=excluded.role,description=excluded.description,instructions=excluded.instructions,modelId=excluded.modelId,permissionPolicyId=excluded.permissionPolicyId,status=excluded.status,builtinToolIds=excluded.builtinToolIds,position=excluded.position,createdAt=coalesce(digital_workers.createdAt,excluded.createdAt),updatedAt=CASE WHEN digital_workers.name IS NOT excluded.name OR digital_workers.role IS NOT excluded.role OR digital_workers.description IS NOT excluded.description OR digital_workers.instructions IS NOT excluded.instructions OR digital_workers.modelId IS NOT excluded.modelId OR digital_workers.permissionPolicyId IS NOT excluded.permissionPolicyId OR digital_workers.status IS NOT excluded.status OR digital_workers.builtinToolIds IS NOT excluded.builtinToolIds THEN excluded.updatedAt ELSE coalesce(digital_workers.updatedAt,excluded.updatedAt) END,managed=1`);
          state.workers.entries.forEach((worker, position) =>
            workerInsert.run({
              id: worker.id,
              data: JSON.stringify(worker),
              name: worker.name,
              role: worker.role,
              description: worker.description,
              instructions: worker.instructions,
              modelId: worker.modelId,
              permissionPolicyId: worker.permissionPolicyId,
              status: worker.status,
              builtinToolIds: JSON.stringify(worker.toolIds.filter((id) => !id.startsWith('mcp_'))),
              position,
              now,
            }),
          );
          this.client.prepare('UPDATE skill_catalog SET managed=0 WHERE managed=1').run();
          const skillInsert = this.client
            .prepare(`INSERT INTO skill_catalog(id,data,name,description,document,version,position,createdAt,updatedAt,managed) VALUES(@id,@data,@name,@description,@document,@version,@position,@now,@now,1)
          ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,document=excluded.document,version=excluded.version,position=excluded.position,createdAt=coalesce(skill_catalog.createdAt,excluded.createdAt),updatedAt=CASE WHEN skill_catalog.version IS NOT excluded.version THEN excluded.updatedAt ELSE coalesce(skill_catalog.updatedAt,excluded.updatedAt) END,managed=1`);
          compiled.forEach((skill, position) =>
            skillInsert.run({
              id: skill.id,
              data: JSON.stringify({
                id: skill.id,
                name: skill.name,
                description: skill.description,
                version: skill.version,
              }),
              name: skill.name,
              description: skill.description,
              document: state.skills.entries[position]!.document,
              version: skill.version,
              position,
              now,
            }),
          );

          for (const table of [
            'worker_skills',
            'worker_mcp_servers',
            'skill_resources',
            'mcp_allowed_tools',
            'mcp_credentials',
          ])
            this.client.prepare(`DELETE FROM ${table}`).run();
          const skillBinding = this.client.prepare(
            'INSERT INTO worker_skills(workerId,skillId,position) VALUES(?,?,?)',
          );
          const resourceInsert = this.client.prepare(
            'INSERT INTO skill_resources(skillId,path,content,position) VALUES(?,?,?,?)',
          );
          state.skills.entries.forEach((entry, i) => {
            entry.workerIds.forEach((id, position) =>
              skillBinding.run(id, compiled[i]!.id, position),
            );
            Object.entries(entry.resources).forEach(([path, content], position) =>
              resourceInsert.run(compiled[i]!.id, path, content, position),
            );
          });
          const ids = new Set(state.mcp.entries.map((entry) => entry.config.id));
          const remove = this.client.prepare('DELETE FROM mcp_servers WHERE id=?');
          for (const row of this.rows('SELECT id FROM mcp_servers'))
            if (!ids.has(String(row.id))) remove.run(row.id);
          const serverInsert = this.client
            .prepare(`INSERT INTO mcp_servers(id,name,transport,connectionConfig,enabled,timeoutMs,configurationRevision,position,createdAt,updatedAt) VALUES(@id,@name,@transport,@connectionConfig,@enabled,@timeoutMs,@configurationRevision,@position,@now,@now)
          ON CONFLICT(id) DO UPDATE SET name=excluded.name,transport=excluded.transport,connectionConfig=excluded.connectionConfig,enabled=excluded.enabled,timeoutMs=excluded.timeoutMs,configurationRevision=excluded.configurationRevision,position=excluded.position,updatedAt=CASE WHEN mcp_servers.name IS NOT excluded.name OR mcp_servers.transport IS NOT excluded.transport OR mcp_servers.connectionConfig IS NOT excluded.connectionConfig OR mcp_servers.enabled IS NOT excluded.enabled OR mcp_servers.timeoutMs IS NOT excluded.timeoutMs OR mcp_servers.configurationRevision IS NOT excluded.configurationRevision THEN excluded.updatedAt ELSE mcp_servers.updatedAt END`);
          const toolInsert = this.client.prepare(
            'INSERT INTO mcp_allowed_tools(serverId,toolName,position) VALUES(?,?,?)',
          );
          const mcpBinding = this.client.prepare(
            'INSERT INTO worker_mcp_servers(workerId,serverId,position) VALUES(?,?,?)',
          );
          state.mcp.entries.forEach((entry, position) => {
            const { id, transport, enabled, timeoutMs, allowedTools, ...connection } = entry.config;
            serverInsert.run({
              id,
              name: entry.name,
              transport,
              enabled: Number(enabled),
              timeoutMs,
              connectionConfig: JSON.stringify(connection),
              configurationRevision: entry.configurationRevision ?? 0,
              position,
              now,
            });
            allowedTools.forEach((tool, order) => toolInsert.run(id, tool, order));
            entry.workerIds.forEach((worker, order) => mcpBinding.run(worker, id, order));
          });
          const credentialInsert = this.client.prepare(
            'INSERT INTO mcp_credentials(serverId,value) VALUES(?,?)',
          );
          for (const [id, value] of Object.entries(state.mcp.secrets))
            credentialInsert.run(id, value);
          this.client
            .prepare(
              `INSERT INTO configuration_state(id,workersRevision,skillsRevision,mcpRevision,importSource,initializedAt) VALUES(1,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET workersRevision=excluded.workersRevision,skillsRevision=excluded.skillsRevision,mcpRevision=excluded.mcpRevision`,
            )
            .run(
              state.workers.revision,
              state.skills.revision,
              state.mcp.revision,
              this.importSource,
              now,
            );
        })
        .immediate();
      this.initializationPending = false;
    } catch (error) {
      if (error instanceof PlatformError && error.status === 409) throw error;
      throw new PlatformError(
        'MANAGEMENT_SETTINGS_SAVE_FAILED',
        '数据库配置保存失败，原配置保持不变',
        500,
      );
    }
  }
}
