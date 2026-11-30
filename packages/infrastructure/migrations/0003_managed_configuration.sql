-- Existing data columns remain compatibility caches for historical catalogs.
-- Managed configuration reads only the typed columns and relation tables below.
ALTER TABLE digital_workers ADD COLUMN name TEXT;
ALTER TABLE digital_workers ADD COLUMN role TEXT;
ALTER TABLE digital_workers ADD COLUMN description TEXT;
ALTER TABLE digital_workers ADD COLUMN instructions TEXT;
ALTER TABLE digital_workers ADD COLUMN modelId TEXT REFERENCES model_configs(id);
ALTER TABLE digital_workers ADD COLUMN permissionPolicyId TEXT REFERENCES permission_policies(id);
ALTER TABLE digital_workers ADD COLUMN status TEXT CHECK(status IN ('active','disabled'));
ALTER TABLE digital_workers ADD COLUMN builtinToolIds TEXT CHECK(builtinToolIds IS NULL OR json_valid(builtinToolIds));
ALTER TABLE digital_workers ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
ALTER TABLE digital_workers ADD COLUMN createdAt TEXT;
ALTER TABLE digital_workers ADD COLUMN updatedAt TEXT;
ALTER TABLE digital_workers ADD COLUMN managed INTEGER NOT NULL DEFAULT 0 CHECK(managed IN (0,1) AND (managed=0 OR (name IS NOT NULL AND role IS NOT NULL AND description IS NOT NULL AND instructions IS NOT NULL AND modelId IS NOT NULL AND permissionPolicyId IS NOT NULL AND status IS NOT NULL AND builtinToolIds IS NOT NULL AND createdAt IS NOT NULL AND updatedAt IS NOT NULL)));

ALTER TABLE skill_catalog ADD COLUMN name TEXT;
ALTER TABLE skill_catalog ADD COLUMN description TEXT;
ALTER TABLE skill_catalog ADD COLUMN document TEXT;
ALTER TABLE skill_catalog ADD COLUMN version TEXT;
ALTER TABLE skill_catalog ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
ALTER TABLE skill_catalog ADD COLUMN createdAt TEXT;
ALTER TABLE skill_catalog ADD COLUMN updatedAt TEXT;
ALTER TABLE skill_catalog ADD COLUMN managed INTEGER NOT NULL DEFAULT 0 CHECK(managed IN (0,1) AND (managed=0 OR (name IS NOT NULL AND description IS NOT NULL AND document IS NOT NULL AND version IS NOT NULL AND createdAt IS NOT NULL AND updatedAt IS NOT NULL)));

CREATE TABLE skill_resources (
  skillId TEXT NOT NULL REFERENCES skill_catalog(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY(skillId,path)
);
CREATE TABLE worker_skills (
  workerId TEXT NOT NULL REFERENCES digital_workers(id),
  skillId TEXT NOT NULL REFERENCES skill_catalog(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  PRIMARY KEY(workerId,skillId)
);
CREATE INDEX skill_workers ON worker_skills(skillId,position);

CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  transport TEXT NOT NULL CHECK(transport IN ('stdio','streamable-http')),
  connectionConfig TEXT NOT NULL CHECK(json_valid(connectionConfig)),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  timeoutMs INTEGER NOT NULL CHECK(timeoutMs BETWEEN 100 AND 60000),
  configurationRevision INTEGER NOT NULL CHECK(configurationRevision>=0),
  position INTEGER NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE mcp_allowed_tools (
  serverId TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  toolName TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY(serverId,toolName)
);
CREATE TABLE worker_mcp_servers (
  workerId TEXT NOT NULL REFERENCES digital_workers(id),
  serverId TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  PRIMARY KEY(workerId,serverId)
);
CREATE INDEX mcp_workers ON worker_mcp_servers(serverId,position);
CREATE TABLE mcp_credentials (
  serverId TEXT PRIMARY KEY REFERENCES mcp_servers(id) ON DELETE CASCADE,
  value TEXT NOT NULL
);
CREATE TABLE configuration_state (
  id INTEGER PRIMARY KEY CHECK(id=1),
  workersRevision INTEGER NOT NULL CHECK(workersRevision>=0),
  skillsRevision INTEGER NOT NULL CHECK(skillsRevision>=0),
  mcpRevision INTEGER NOT NULL CHECK(mcpRevision>=0),
  importSource TEXT NOT NULL,
  initializedAt TEXT NOT NULL
);
