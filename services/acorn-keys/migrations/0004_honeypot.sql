CREATE TABLE honeypot_hits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  path TEXT NOT NULL,
  method TEXT NOT NULL,
  ip TEXT NOT NULL,
  country TEXT,
  asn INTEGER,
  as_org TEXT,
  user_agent TEXT NOT NULL
);

CREATE INDEX idx_honeypot_hits_ts ON honeypot_hits(ts);
CREATE INDEX idx_honeypot_hits_ip_ts ON honeypot_hits(ip, ts);

CREATE TABLE honeypot_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);