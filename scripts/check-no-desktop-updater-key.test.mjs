import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const script = new URL("./check-no-desktop-updater-key.mjs", import.meta.url)
  .pathname;
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

test("passes when apps/desktop has no updater key copies", () => {
  execFileSync(process.execPath, [script], { stdio: "pipe" });
});

test("fails when a stale apps/desktop updater key exists", () => {
  const dir = join(repoRoot, "apps/desktop");
  mkdirSync(dir, { recursive: true });
  const staleKey = join(dir, ".tauri-updater-key");
  const fd = openSync(staleKey, "w");
  closeSync(fd);

  try {
    assert.throws(
      () => execFileSync(process.execPath, [script], { stdio: "pipe" }),
      (error) => error.status === 1,
    );
  } finally {
    rmSync(staleKey, { force: true });
  }
});
