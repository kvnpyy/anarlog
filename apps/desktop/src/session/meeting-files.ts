import { join } from "@tauri-apps/api/path";

import { commands as fsSyncCommands } from "@anlg/plugin-fs-sync";
import { commands as fs2Commands } from "@anlg/plugin-fs2";
import { commands as openerCommands } from "@anlg/plugin-opener2";
import type { RenderTranscriptHuman } from "@anlg/plugin-transcription";

import { getStoredNoteMarkdown } from "./components/note-input/header-shared";
import {
  buildTranscriptExportSegments,
  formatTranscriptExportSegments,
} from "./components/note-input/transcript/export-data";

import { liveQueryClient } from "~/db";
import { preloadSession } from "~/session/queries";
import type { EditorView } from "~/store/zustand/tabs/schema";
import {
  loadSessionTranscriptRecords,
  type TranscriptRecord,
} from "~/stt/queries";
import {
  buildRenderTranscriptRequestFromRows,
  collectAssignedHumanIdsFromTranscriptRows,
} from "~/stt/render-transcript";
import { collectSuggestedSpeakerAssignments } from "~/stt/speaker-identity";

export const MEETING_NOTE_FILE = "notes.md";
export const MEETING_SUMMARY_FILE = "summary.md";
export const MEETING_TRANSCRIPT_FILE = "transcript.txt";

const MEETING_TEXT_FILES = [
  MEETING_NOTE_FILE,
  MEETING_SUMMARY_FILE,
  MEETING_TRANSCRIPT_FILE,
] as const;

export type MeetingSummaryText = {
  id: string;
  title: string;
  markdown: string;
};

export function summaryClipboardText({
  currentView,
  summaries,
}: {
  currentView: EditorView;
  summaries: MeetingSummaryText[];
}): string {
  const written = summaries.flatMap((summary) => {
    const markdown = summary.markdown.trim();
    return markdown ? [markdown] : [];
  });

  if (currentView.type === "enhanced") {
    const open = summaries
      .find((summary) => summary.id === currentView.id)
      ?.markdown.trim();
    if (open) {
      return open;
    }
  }

  return written.join("\n\n");
}

export function meetingFolderFiles({
  memoMarkdown,
  summaries,
  transcript,
}: {
  memoMarkdown: string;
  summaries: MeetingSummaryText[];
  transcript: string;
}): Array<{ name: string; content: string | null }> {
  const notes = memoMarkdown.trim();
  const summary = formatSummaries(summaries);
  const transcriptText = transcript.trim();

  return [
    {
      name: MEETING_NOTE_FILE,
      content: notes ? `${notes}\n` : null,
    },
    {
      name: MEETING_SUMMARY_FILE,
      content: summary ? `${summary}\n` : null,
    },
    {
      name: MEETING_TRANSCRIPT_FILE,
      content: transcriptText ? `${transcriptText}\n` : null,
    },
  ];
}

function formatSummaries(summaries: MeetingSummaryText[]): string {
  const written = summaries.flatMap((summary) => {
    const markdown = summary.markdown.trim();
    if (!markdown) {
      return [];
    }
    return [{ title: summary.title.trim() || "Summary", markdown }];
  });

  if (written.length === 0) {
    return "";
  }

  if (written.length === 1) {
    return written[0]?.markdown ?? "";
  }

  return written
    .map((summary) => `## ${summary.title}\n\n${summary.markdown}`)
    .join("\n\n");
}

export async function syncMeetingFolder(
  directory: string,
  files: Array<{ name: string; content: string | null }>,
) {
  const known = new Set<string>(MEETING_TEXT_FILES);
  await Promise.all(
    files
      .filter((file) => known.has(file.name))
      .map(async (file) => {
        const path = await join(directory, file.name);
        if (file.content == null) {
          const result = await fs2Commands.remove(path);
          if (result.status === "error") {
            throw new Error(result.error);
          }
          return;
        }

        const result = await fs2Commands.writeTextFile(path, file.content);
        if (result.status === "error") {
          throw new Error(result.error);
        }
      }),
  );
}

export async function openMeetingFolder(sessionId: string) {
  const directory = await fsSyncCommands.sessionDir(sessionId);
  if (directory.status === "error") {
    throw new Error(directory.error);
  }

  try {
    const documents = await loadMeetingFolderDocuments(sessionId);
    await syncMeetingFolder(directory.data, documents);
  } catch (error) {
    console.error("[session] failed to write meeting files", error);
  }

  await openerCommands.openPath(directory.data, null);
}

async function loadMeetingFolderDocuments(sessionId: string) {
  const [session, summaries, transcript] = await Promise.all([
    preloadSession(sessionId),
    loadSummaryTexts(sessionId),
    loadTranscriptText(sessionId),
  ]);

  return meetingFolderFiles({
    memoMarkdown: getStoredNoteMarkdown(session?.raw_md),
    summaries,
    transcript,
  });
}

async function loadSummaryTexts(
  sessionId: string,
): Promise<MeetingSummaryText[]> {
  const rows = await liveQueryClient.execute<{
    id: string;
    title: string;
    body: string;
  }>(
    `
      SELECT id, title, body
      FROM session_documents
      WHERE session_id = ?
        AND kind IN ('summary', 'template_output')
        AND deleted_at IS NULL
      ORDER BY sort_order, id
    `,
    [sessionId],
  );

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    markdown: getStoredNoteMarkdown(row.body),
  }));
}

async function loadTranscriptText(sessionId: string): Promise<string> {
  const transcripts = await loadSessionTranscriptRecords(sessionId);
  if (transcripts.length === 0) {
    return "";
  }

  const participantRows = await liveQueryClient.execute<{ human_id: string }>(
    `
      SELECT DISTINCT human_id
      FROM session_participants
      WHERE session_id = ?
        AND human_id <> ''
        AND deleted_at IS NULL
      ORDER BY human_id
    `,
    [sessionId],
  );
  const participantHumanIds = participantRows.map((row) => row.human_id);
  const rows = transcripts.map(transcriptRow);
  const assignedHumanIds = collectAssignedHumanIdsFromTranscriptRows(rows);
  const suggestions = transcripts.flatMap((transcript) =>
    collectSuggestedSpeakerAssignments(transcript.speakerHints),
  );
  const humanIds = [
    ...new Set([
      ...participantHumanIds,
      ...assignedHumanIds,
      ...suggestions.map((suggestion) => suggestion.humanId),
      transcripts[0]?.ownerUserId ?? "",
    ]),
  ].filter(Boolean);
  const humans = await loadHumans(humanIds);
  const request = buildRenderTranscriptRequestFromRows(
    rows,
    { humans, selfHumanId: transcripts[0]?.ownerUserId },
    participantHumanIds,
  );
  if (!request) {
    return "";
  }

  const segments = await buildTranscriptExportSegments(request);
  return formatTranscriptExportSegments(segments);
}

function transcriptRow(transcript: TranscriptRecord) {
  return {
    started_at: transcript.startedAt,
    words: transcript.words,
    speaker_hints: transcript.speakerHints,
  };
}

async function loadHumans(
  humanIds: string[],
): Promise<RenderTranscriptHuman[]> {
  if (humanIds.length === 0) {
    return [];
  }

  const placeholders = humanIds.map(() => "?").join(", ");
  const rows = await liveQueryClient.execute<{ id: string; name: string }>(
    `
      SELECT id, name
      FROM humans
      WHERE id IN (${placeholders})
        AND name <> ''
        AND deleted_at IS NULL
      ORDER BY id
    `,
    humanIds,
  );
  return rows.map((row) => ({ human_id: row.id, name: row.name }));
}
