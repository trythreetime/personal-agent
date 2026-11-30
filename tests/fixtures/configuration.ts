import { createRequire } from 'node:module';
import { join } from 'node:path';
import type Database from 'better-sqlite3';

const Sqlite = createRequire(
  new URL('../../packages/infrastructure/package.json', import.meta.url),
)('better-sqlite3') as typeof Database;
export function configurationDatabase<T>(
  directory: string,
  action: (db: Database.Database) => T,
): T {
  const db = new Sqlite(join(directory, 'platform.sqlite'));
  db.pragma('foreign_keys = ON');
  try {
    return action(db);
  } finally {
    db.close();
  }
}
export function configurationRows(directory: string) {
  return configurationDatabase(directory, (db) =>
    Object.fromEntries(
      [
        'configuration_state',
        'digital_workers',
        'skill_catalog',
        'skill_resources',
        'worker_skills',
        'mcp_servers',
        'mcp_allowed_tools',
        'worker_mcp_servers',
        'mcp_credentials',
      ].map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]),
    ),
  );
}
export function rejectConfigurationWrites(
  directory: string,
  table: 'skill_resources' | 'mcp_allowed_tools' | 'worker_mcp_servers',
) {
  configurationDatabase(directory, (db) =>
    db.exec(
      `CREATE TRIGGER fail_configuration BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'fixture configuration failure'); END;`,
    ),
  );
  return () => configurationDatabase(directory, (db) => db.exec('DROP TRIGGER fail_configuration'));
}
