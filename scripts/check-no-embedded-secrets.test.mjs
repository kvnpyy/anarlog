import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { findSecrets, needles } from "./check-no-embedded-secrets.mjs";

const script = new URL("./check-no-embedded-secrets.mjs", import.meta.url)
  .pathname;

function xorHex(text) {
  return Buffer.from(Buffer.from(text).map((byte) => byte ^ 0x5a)).toString(
    "hex",
  );
}

function binaryWith(...parts) {
  return Buffer.concat([
    Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2]),
    ...parts.map((part) => Buffer.from(part)),
    Buffer.from([0, 0, 0]),
  ]);
}

test("flags known key prefixes in plain and XOR forms", () => {
  const list = needles({});
  assert.deepEqual(
    findSecrets(binaryWith("x-api-key sk-ant-api03-abc"), list).map(
      (hit) => hit.form,
    ),
    ["plain"],
  );
  assert.equal(
    findSecrets(binaryWith(xorHex("GOCSPX-")), list)[0].form,
    "xor-0x5a hex",
  );
  assert.deepEqual(findSecrets(binaryWith("acorn-hosted"), list), []);
});

test("checks the exact legacy values when they are in the environment", () => {
  const env = {
    ACORN_DEFAULT_STT_API_KEY: "canary-deepgram-0123456789abcdef",
    ACORN_PRO_INVITE_SSH_KEY:
      "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAACANARYLINE\n-----END OPENSSH PRIVATE KEY-----\n",
  };
  const list = needles(env);

  assert.equal(
    findSecrets(binaryWith(xorHex(env.ACORN_DEFAULT_STT_API_KEY)), list)[0]
      .label,
    "ACORN_DEFAULT_STT_API_KEY",
  );
  assert.equal(
    findSecrets(binaryWith("b3BlbnNzaC1rZXktdjEAAAAACANARYLINE"), list)[0]
      .label,
    "ACORN_PRO_INVITE_SSH_KEY (line)",
  );
});

test("exits non-zero when a binary contains a secret", () => {
  const dir = mkdtempSync(join(tmpdir(), "acorn-secret-scan-"));
  const clean = join(dir, "clean.bin");
  const leaky = join(dir, "leaky.bin");
  writeFileSync(clean, binaryWith("nothing to see"));
  writeFileSync(leaky, binaryWith("-----BEGIN OPENSSH PRIVATE KEY-----"));
  const env = { PATH: process.env.PATH };

  execFileSync(process.execPath, [script, clean], { env });
  assert.throws(
    () =>
      execFileSync(process.execPath, [script, leaky], { env, stdio: "pipe" }),
    (error) => error.status === 1,
  );
});
