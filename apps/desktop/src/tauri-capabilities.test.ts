import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const capabilities = readFileSync(
  resolve(process.cwd(), "src-tauri/capabilities/default.json"),
  "utf8",
);
const lib = readFileSync(
  resolve(process.cwd(), "src-tauri/src/lib.rs"),
  "utf8",
);

describe("desktop Tauri runtime permissions", () => {
  it("registers the clipboard plugin Copy transcript uses after the native render", () => {
    expect(lib).toContain("tauri_plugin_clipboard_manager::init()");
    expect(capabilities).toContain("clipboard-manager:allow-write-text");
    expect(capabilities).toContain("clipboard-manager:allow-read-text");
  });

  it("allows the built-in path commands Export and Show in folder call", () => {
    expect(capabilities).toContain('"core:path:default"');
    expect(capabilities).toContain('"fs2:default"');
    expect(capabilities).toContain('"opener2:default"');
  });
});
