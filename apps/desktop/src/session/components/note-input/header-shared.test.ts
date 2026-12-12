import { beforeEach, describe, expect, it, vi } from "vitest";

const { isTauri, writeText, success, error } = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  writeText: vi.fn(() => Promise.resolve()),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri,
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText,
}));

vi.mock("@anlg/ui/components/ui/toast", () => ({
  sonnerToast: { success, error },
}));

import { copyTextToClipboard } from "./header-shared";

describe("copyTextToClipboard", () => {
  beforeEach(() => {
    isTauri.mockReturnValue(true);
    writeText.mockReset();
    writeText.mockResolvedValue(undefined);
    success.mockReset();
    error.mockReset();
    vi.stubGlobal("navigator", {
      clipboard: {
        write: vi.fn(() => Promise.reject(new Error("web clipboard denied"))),
        writeText: vi.fn(() =>
          Promise.reject(new Error("web clipboard denied")),
        ),
      },
    });
  });

  it("copies through the Tauri clipboard plugin when the webview clipboard is denied", async () => {
    const copied = await copyTextToClipboard("Alex: Hello there", {
      success: "Transcript copied to clipboard",
      error: "Couldn't copy the transcript",
    });

    expect(copied).toBe(true);
    expect(writeText).toHaveBeenCalledWith("Alex: Hello there");
    expect(navigator.clipboard.write).not.toHaveBeenCalled();
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(success).toHaveBeenCalledWith("Transcript copied to clipboard");
    expect(error).not.toHaveBeenCalled();
  });

  it("reports the failure when the desktop clipboard plugin rejects the write", async () => {
    writeText.mockRejectedValueOnce(new Error("clipboard plugin denied"));

    const copied = await copyTextToClipboard("Alex: Hello there", {
      success: "Transcript copied to clipboard",
      error: "Couldn't copy the transcript",
    });

    expect(copied).toBe(false);
    expect(error).toHaveBeenCalledWith("Couldn't copy the transcript");
    expect(success).not.toHaveBeenCalled();
  });

  it("keeps the web clipboard for a non-Tauri page", async () => {
    isTauri.mockReturnValue(false);
    const write = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", {
      clipboard: {
        write,
        writeText: vi.fn(),
      },
    });
    vi.stubGlobal(
      "ClipboardItem",
      class ClipboardItem {
        constructor(public items: Record<string, Blob>) {}
      },
    );

    const copied = await copyTextToClipboard("# Notes");

    expect(copied).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledOnce();
  });
});
