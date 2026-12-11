#!/usr/bin/env node
// Fails when a built Acorn binary contains a third-party credential, either
// as plain text or in the XOR-0x5A form older builds used to hide them.
//
// Usage: node scripts/check-no-embedded-secrets.mjs <file>...
//
// Known key prefixes are always checked. When any of the legacy secret
// environment variables are set (for example to canary values in a local
// verification build), their exact values are checked too.
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const XOR_KEY = 0x5a;

const PREFIXES = [
  ["Anthropic API key prefix", "sk-ant-"],
  ["Google OAuth client secret prefix", "GOCSPX-"],
  ["OpenSSH private key header", "-----BEGIN OPENSSH PRIVATE KEY-----"],
];

const LEGACY_SECRET_ENV = [
  "ACORN_DEFAULT_LLM_API_KEY",
  "ACORN_DEFAULT_STT_API_KEY",
  "GOOGLE_CALENDAR_CLIENT_SECRET",
  "ACORN_SHARE_RESEND_API_KEY",
  "ACORN_PRO_INVITE_SSH_KEY",
];

export function needles(env = process.env) {
  const list = [...PREFIXES];
  for (const name of LEGACY_SECRET_ENV) {
    const value = env[name]?.trim();
    if (value) {
      list.push([name, value]);
      // The SSH key was embedded whole; also look for any single line of it.
      for (const line of value.split("\n").map((l) => l.trim())) {
        if (line.length >= 24 && line !== value && !line.startsWith("-----")) {
          list.push([`${name} (line)`, line]);
        }
      }
    }
  }

  return list.flatMap(([label, text]) => {
    const plain = Buffer.from(text, "utf8");
    const xored = Buffer.from(plain.map((byte) => byte ^ XOR_KEY));
    return [
      { label, form: "plain", bytes: plain },
      { label, form: "xor-0x5a", bytes: xored },
      {
        label,
        form: "xor-0x5a hex",
        bytes: Buffer.from(xored.toString("hex"), "utf8"),
      },
    ];
  });
}

export function findSecrets(buffer, list = needles()) {
  return list.filter(({ bytes }) => buffer.includes(bytes));
}

function main(files) {
  if (files.length === 0) {
    console.error("usage: check-no-embedded-secrets.mjs <file>...");
    process.exit(2);
  }

  const list = needles();
  let failed = false;
  for (const file of files) {
    const hits = findSecrets(readFileSync(file), list);
    if (hits.length === 0) {
      console.log(`ok ${basename(file)} (${list.length} patterns)`);
      continue;
    }
    failed = true;
    for (const hit of hits) {
      console.error(`FOUND ${hit.label} [${hit.form}] in ${file}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2));
}
