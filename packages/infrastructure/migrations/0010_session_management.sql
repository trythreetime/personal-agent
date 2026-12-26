ALTER TABLE sessions ADD COLUMN customTitle TEXT;
ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1));
ALTER TABLE sessions ADD COLUMN deletedAt TEXT;
ALTER TABLE sessions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
CREATE INDEX session_directory ON sessions(workerId, deletedAt, pinned);
