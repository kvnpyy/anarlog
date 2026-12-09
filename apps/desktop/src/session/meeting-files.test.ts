import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/path", () => ({
  join: (...parts: string[]) => parts.join("/"),
}));

const fs2 = vi.hoisted(() => ({
  remove: vi.fn(() => Promise.resolve({ status: "ok" as const, data: null })),
  writeTextFile: vi.fn(() =>
    Promise.resolve({ status: "ok" as const, data: null }),
  ),
}));

vi.mock("@anlg/plugin-fs2", () => ({
  commands: fs2,
}));

import {
  MEETING_NOTE_FILE,
  MEETING_SUMMARY_FILE,
  MEETING_TRANSCRIPT_FILE,
  meetingFolderFiles,
  summaryClipboardText,
  syncMeetingFolder,
} from "./meeting-files";

describe("summaryClipboardText", () => {
  const summaries = [
    { id: "summary-1", title: "Summary", markdown: "Decided to ship Friday." },
    { id: "summary-2", title: "Follow-up", markdown: "Send the deck." },
  ];

  it("copies the open summary", () => {
    expect(
      summaryClipboardText({
        currentView: { type: "enhanced", id: "summary-2" },
        summaries,
      }),
    ).toBe("Send the deck.");
  });

  it("copies every summary from the transcript", () => {
    expect(
      summaryClipboardText({
        currentView: { type: "transcript" },
        summaries,
      }),
    ).toBe("Decided to ship Friday.\n\nSend the deck.");
  });
});

describe("meetingFolderFiles", () => {
  it("writes the notes, summary, and transcript beside the recording", () => {
    expect(
      meetingFolderFiles({
        memoMarkdown: "My own notes",
        summaries: [
          { id: "summary-1", title: "Summary", markdown: "The decision." },
        ],
        transcript: "Alex: Hello",
      }),
    ).toEqual([
      { name: MEETING_NOTE_FILE, content: "My own notes\n" },
      { name: MEETING_SUMMARY_FILE, content: "The decision.\n" },
      { name: MEETING_TRANSCRIPT_FILE, content: "Alex: Hello\n" },
    ]);
  });

  it("heads each summary when a meeting has more than one", () => {
    expect(
      meetingFolderFiles({
        memoMarkdown: "",
        summaries: [
          { id: "summary-1", title: "Summary", markdown: "First." },
          { id: "summary-2", title: "Follow-up", markdown: "Second." },
        ],
        transcript: "",
      }),
    ).toEqual([
      { name: MEETING_NOTE_FILE, content: null },
      {
        name: MEETING_SUMMARY_FILE,
        content: "## Summary\n\nFirst.\n\n## Follow-up\n\nSecond.\n",
      },
      { name: MEETING_TRANSCRIPT_FILE, content: null },
    ]);
  });
});

describe("syncMeetingFolder", () => {
  it("writes current text and removes files that no longer have content", async () => {
    fs2.writeTextFile.mockClear();
    fs2.remove.mockClear();

    await syncMeetingFolder("/vault/sessions/meeting", [
      { name: MEETING_NOTE_FILE, content: "Notes\n" },
      { name: MEETING_SUMMARY_FILE, content: null },
      { name: MEETING_TRANSCRIPT_FILE, content: "Alex: Hello\n" },
      { name: "audio.mp3", content: "leave the recording alone" },
    ]);

    expect(fs2.writeTextFile).toHaveBeenCalledWith(
      "/vault/sessions/meeting/notes.md",
      "Notes\n",
    );
    expect(fs2.writeTextFile).toHaveBeenCalledWith(
      "/vault/sessions/meeting/transcript.txt",
      "Alex: Hello\n",
    );
    expect(fs2.remove).toHaveBeenCalledWith(
      "/vault/sessions/meeting/summary.md",
    );
    expect(fs2.writeTextFile).not.toHaveBeenCalledWith(
      "/vault/sessions/meeting/audio.mp3",
      expect.anything(),
    );
  });
});
