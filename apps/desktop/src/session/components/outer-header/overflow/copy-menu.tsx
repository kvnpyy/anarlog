import { Trans, useLingui } from "@lingui/react/macro";
import { Copy } from "@phosphor-icons/react";
import { useMemo } from "react";

import { DropdownMenuItem } from "@anlg/ui/components/ui/dropdown-menu";
import { sonnerToast } from "@anlg/ui/components/ui/toast";

import {
  copyTextToClipboard,
  getStoredNoteMarkdown,
} from "~/session/components/note-input/header-shared";
import {
  buildTranscriptExportSegments,
  formatTranscriptExportSegments,
} from "~/session/components/note-input/transcript/export-data";
import { useSessionTranscriptRenderData } from "~/session/components/note-input/transcript/render-request-hooks";
import { summaryClipboardText } from "~/session/meeting-files";
import { useEnhancedNoteRecords, useSession } from "~/session/queries";
import type { EditorView } from "~/store/zustand/tabs/schema";

export function CopyMeetingItems({
  sessionId,
  currentView,
  onInvoked,
}: {
  sessionId: string;
  currentView: EditorView;
  onInvoked?: () => void;
}) {
  const { t } = useLingui();
  const memoMarkdown = getStoredNoteMarkdown(useSession(sessionId)?.raw_md);
  const summaries = useEnhancedNoteRecords(sessionId);
  const summaryText = useMemo(
    () =>
      summaries.map((summary) => ({
        id: summary.id,
        title: summary.title,
        markdown: getStoredNoteMarkdown(summary.content),
      })),
    [summaries],
  );
  const notes = memoMarkdown.trim();
  const summary = summaryClipboardText({
    currentView,
    summaries: summaryText,
  });
  const { request: transcriptRequest } =
    useSessionTranscriptRenderData(sessionId);

  const copyNotes = () => {
    onInvoked?.();
    if (!notes) {
      return;
    }
    void copyTextToClipboard(notes, {
      success: t`Notes copied to clipboard`,
      error: t`Couldn't copy the notes`,
    });
  };

  const copySummary = () => {
    onInvoked?.();
    if (!summary) {
      return;
    }
    void copyTextToClipboard(summary, {
      success: t`Summary copied to clipboard`,
      error: t`Couldn't copy the summary`,
    });
  };

  const copyTranscript = () => {
    onInvoked?.();
    if (!transcriptRequest) {
      return;
    }

    void buildTranscriptExportSegments(transcriptRequest)
      .then((segments) => {
        const text = formatTranscriptExportSegments(segments);
        if (!text) {
          return;
        }
        return copyTextToClipboard(text, {
          success: t`Transcript copied to clipboard`,
          error: t`Couldn't copy the transcript`,
        });
      })
      .catch((error) => {
        console.error("[session] failed to copy transcript", error);
        sonnerToast.error(t`Couldn't copy the transcript`);
      });
  };

  return (
    <>
      {notes ? (
        <DropdownMenuItem onClick={copyNotes} className="cursor-pointer">
          <Copy />
          <span>
            <Trans>Copy your notes</Trans>
          </span>
        </DropdownMenuItem>
      ) : null}
      {summary ? (
        <DropdownMenuItem onClick={copySummary} className="cursor-pointer">
          <Copy />
          <span>
            <Trans>Copy summary</Trans>
          </span>
        </DropdownMenuItem>
      ) : null}
      {transcriptRequest ? (
        <DropdownMenuItem onClick={copyTranscript} className="cursor-pointer">
          <Copy />
          <span>
            <Trans>Copy transcript</Trans>
          </span>
        </DropdownMenuItem>
      ) : null}
    </>
  );
}
