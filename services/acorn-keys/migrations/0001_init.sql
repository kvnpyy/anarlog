-- Ledgers that used to live in the kvnpyy/acorn-pro-invites git repo.

CREATE TABLE installs (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  platform TEXT,
  app_version TEXT,
  network_hash TEXT
);

CREATE TABLE invite_codes (
  hash TEXT PRIMARY KEY,
  redeemed_at INTEGER,
  redeemed_install_id TEXT,
  note TEXT
);

CREATE TABLE shares (
  code TEXT PRIMARY KEY,
  referrer_mailbox_hash TEXT NOT NULL,
  owner_install_id TEXT,
  granted_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE share_redeems (
  referred_mailbox_hash TEXT PRIMARY KEY,
  code TEXT NOT NULL REFERENCES shares(code),
  install_id TEXT,
  redeemed_at INTEGER NOT NULL
);

CREATE INDEX share_redeems_code ON share_redeems(code);

CREATE TABLE share_verifications (
  install_id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  mailbox_hash TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
