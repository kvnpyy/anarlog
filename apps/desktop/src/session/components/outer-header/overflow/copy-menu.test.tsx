import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { copyTextToClipboard, buildTranscriptExportSegments } = vi.hoisted(
  () => ({
    copyTextToClipboard: vi.fn(() => Promise.resolve(true)),
    buildTranscriptExportSegments: vi.fn(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve([
              { speaker: "Alex", text: "We should ship the fix." },
              { speaker: "Sam", text: "Agreed." },
            ]);
          }, 0);
        }),
    ),
  }),
);

vi.mock("@anlg/ui/components/ui/dropdown-menu", () => ({
  DropdownMenuItem: ({
    children,
    onClick,
  }: {
    children: React.ReactNode;
    onClick?: () => void;
  }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}));

vi.mock("@anlg/ui/components/ui/toast", () => ({
  sonnerToast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("~/session/components/note-input/header-shared", () => ({
  copyTextToClipboard,
  getStoredNoteMarkdown: (content: string | undefined) => content?.trim() ?? "",
}));

vi.mock("~/session/components/note-input/transcript/export-data", () => ({
  buildTranscriptExportSegments,
  formatTranscriptExportSegments: (
    segments: Array<{ speaker: string | null; text: string }>,
  ) =>
    segments
      .map((segment) => `${segment.speaker ?? "Speaker"}: ${segment.text}`)
      .join("\n\n"),
}));

vi.mock(
  "~/session/components/note-input/transcript/render-request-hooks",
  () => ({
    useSessionTranscriptRenderData: () => ({
      request: { transcripts: [{ words: [{ id: "w1" }] }] },
    }),
  }),
);

vi.mock("~/session/queries", () => ({
  useSession: () => ({ raw_md: "Bring the notes." }),
  useEnhancedNoteRecords: () => [
    { id: "summary-1", title: "Summary", content: "Ship on Friday." },
  ],
}));

import { CopyMeetingItems } from "./copy-menu";

describe("CopyMeetingItems", () => {
  afterEach(() => {
    cleanup();
  });

  it("copies the rendered transcript after the native render finishes", async () => {
    render(
      <CopyMeetingItems sessionId="session-1" currentView={{ type: "raw" }} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy transcript" }));

    await waitFor(() => {
      expect(copyTextToClipboard).toHaveBeenCalledWith(
        "Alex: We should ship the fix.\n\nSam: Agreed.",
        expect.objectContaining({
          error: "Couldn't copy the transcript",
        }),
      );
    });
    expect(buildTranscriptExportSegments).toHaveBeenCalledOnce();
  });

  it("copies notes and the summary through the desktop clipboard helper", () => {
    render(
      <CopyMeetingItems
        sessionId="session-1"
        currentView={{ type: "enhanced", id: "summary-1" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy your notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy summary" }));

    expect(copyTextToClipboard).toHaveBeenCalledWith(
      "Bring the notes.",
      expect.objectContaining({ error: "Couldn't copy the notes" }),
    );
    expect(copyTextToClipboard).toHaveBeenCalledWith(
      "Ship on Friday.",
      expect.objectContaining({ error: "Couldn't copy the summary" }),
    );
  });
});
