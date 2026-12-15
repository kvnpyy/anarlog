import { accessSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const stalePaths = [
  join(repoRoot, "apps/desktop/.tauri-updater-key"),
  join(repoRoot, "apps/desktop/.tauri-updater-key.pub"),
];

function pathExists(path) {
  try {
    accessSync(path);
    return true;
  } catch {
    return false;
  }
}

const present = stalePaths.filter(pathExists);

if (present.length > 0) {
  console.error(
    "Stale Tauri updater key material must not live under apps/desktop/. " +
      "Use the repo-root key (ID 45DF91DF7BF281CC) only. Found:",
  );
  for (const path of present) {
    console.error(`  ${path}`);
  }
  process.exit(1);
}
