ALTER TABLE installs ADD COLUMN last_seen INTEGER;
ALTER TABLE installs ADD COLUMN os_version TEXT;
ALTER TABLE installs ADD COLUMN channel TEXT;

CREATE TABLE telemetry_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  install_id TEXT NOT NULL,
  name TEXT NOT NULL,
  ts INTEGER NOT NULL,
  app_version TEXT,
  platform TEXT,
  props TEXT NOT NULL DEFAULT '{}',
  FOREIGN KEY (install_id) REFERENCES installs(id)
);

CREATE INDEX idx_telemetry_events_install_ts ON telemetry_events(install_id, ts);
CREATE INDEX idx_telemetry_events_name_ts ON telemetry_events(name, ts);

CREATE TABLE telemetry_heartbeat_log (
  install_id TEXT NOT NULL,
  ts INTEGER NOT NULL
);

CREATE INDEX idx_telemetry_heartbeat_install_ts ON telemetry_heartbeat_log(install_id, ts);