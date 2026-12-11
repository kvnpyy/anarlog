#!/usr/bin/env node
// Prints SQL that copies the old GitHub ledgers (kvnpyy/acorn-pro-invites) into D1.
// Run it after the old deploy key is revoked, so the ledger can no longer change:
//
//   node scripts/import-legacy-ledger.mjs > /tmp/legacy.sql
//   pnpm exec wrangler d1 execute acorn-keys --remote --file /tmp/legacy.sql
//
// Safe to run more than once. Imported share redeems have no install id, so
// those people keep the Pro they already got locally but the server treats
// their installs as free until they redeem again.

const BASE =
  process.env.LEGACY_LEDGER_BASE ??
  "https://raw.githubusercontent.com/kvnpyy/acorn-pro-invites/main";
const HEX64 = /^[a-f0-9]{64}$/;
const SHARE_CODE = /^[a-f0-9]{24}$/;

async function readJson(name) {
  const response = await fetch(`${BASE}/${name}`);
  if (response.status === 404) {
    return {};
  }
  if (!response.ok) {
    throw new Error(`${name}: HTTP ${response.status}`);
  }
  return response.json();
}

function quote(value) {
  if (value === null || value === undefined) {
    return "NULL";
  }
  if (typeof value === "number") {
    return String(Math.trunc(value));
  }
  return `'${String(value).replaceAll("'", "''")}'`;
}

const now = Date.now();
const lines = [];

const invites = await readJson("redeemed.json");
for (const entry of invites.redeemed ?? []) {
  const hash = String(entry).toLowerCase();
  if (!HEX64.test(hash)) {
    continue;
  }
  lines.push(
    `INSERT INTO invite_codes (hash, note) VALUES (${quote(hash)}, 'legacy-ledger') ON CONFLICT(hash) DO NOTHING;`,
    `UPDATE invite_codes SET redeemed_at = ${now}, redeemed_install_id = 'legacy-ledger' WHERE hash = ${quote(hash)} AND redeemed_at IS NULL;`,
  );
}

const shares = await readJson("shares.json");
for (const share of shares.shares ?? []) {
  const code = String(share.code ?? "").toLowerCase();
  const referrer = String(share.referrer_mailbox_hash ?? "").toLowerCase();
  if (!SHARE_CODE.test(code) || !HEX64.test(referrer)) {
    continue;
  }
  // Legacy granted_at is Unix seconds; D1 stores milliseconds.
  const grantedAt =
    typeof share.granted_at === "number" ? share.granted_at * 1000 : null;
  lines.push(
    `INSERT INTO shares (code, referrer_mailbox_hash, owner_install_id, granted_at, created_at) VALUES (${quote(code)}, ${quote(referrer)}, NULL, ${quote(grantedAt)}, ${now}) ON CONFLICT(code) DO NOTHING;`,
  );
  for (const redeem of share.redeems ?? []) {
    const hash = String(redeem).toLowerCase();
    if (HEX64.test(hash)) {
      lines.push(
        `INSERT INTO share_redeems (referred_mailbox_hash, code, install_id, redeemed_at) VALUES (${quote(hash)}, ${quote(code)}, NULL, ${now}) ON CONFLICT(referred_mailbox_hash) DO NOTHING;`,
      );
    }
  }
}

process.stdout.write(`${lines.join("\n")}\n`);
console.error(`${lines.length} statements`);
