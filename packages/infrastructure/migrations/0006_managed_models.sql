ALTER TABLE model_configs ADD COLUMN managed INTEGER NOT NULL DEFAULT 0;
CREATE TABLE model_settings (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
CREATE TABLE model_credentials (ref TEXT PRIMARY KEY, modelId TEXT NOT NULL REFERENCES model_configs(id), value TEXT NOT NULL);
