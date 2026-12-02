CREATE TABLE model_providers (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE model_provider_models (
  modelId TEXT PRIMARY KEY REFERENCES model_configs(id),
  providerId TEXT NOT NULL REFERENCES model_providers(id),
  data TEXT NOT NULL
);
CREATE INDEX model_provider_members ON model_provider_models(providerId);
CREATE TABLE model_provider_credentials (
  ref TEXT PRIMARY KEY,
  providerId TEXT NOT NULL REFERENCES model_providers(id),
  value TEXT NOT NULL
);
