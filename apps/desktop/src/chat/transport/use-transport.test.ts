import { describe, expect, it } from "vitest";

import {
  appendAiKnowledgeWindowGuidance,
  appendFolderAskToolGuidance,
  appendGlobalAskToolGuidance,
  appendLiveAskToolGuidance,
  appendMeetingContextToolGuidance,
  omitLiveAskTools,
} from "./use-transport";

describe("chat transport prompt guidance", () => {
  it("tells chat to use typed meeting search tools", () => {
    const prompt = appendMeetingContextToolGuidance("Base prompt");

    expect(prompt).toContain("Base prompt");
    expect(prompt).toContain("Use list_meetings");
    expect(prompt).toContain("Use search_meetings");
    expect(prompt).toContain("pass that exact name as account");
    expect(prompt).toContain("search_calendar_events");
    expect(prompt).toContain("jane.doe, jane_doe, and jane-doe are Jane Doe");
    expect(prompt).toContain("njuly@ matches July, not Julie");
    expect(prompt).toContain("name the sender and the recipients");
    expect(prompt).toContain('write "you" and "your"');
    expect(prompt).toContain("wrong voice");
    expect(prompt).toContain("read the earlier meetings");
    expect(prompt).toContain("dictionaryTerms");
    expect(prompt).toContain("Do not mix facts from another account");
    expect(prompt).toContain("Not in the notes");
    expect(prompt).toContain(
      "Metrics (how they will measure success), Economic Buyer, Decision Criteria, Decision Process, Paper Process, Identify Pain, Champion, Competition",
    );
    expect(prompt).toContain("still call apply_session_correction");
    expect(prompt).toContain(
      "Use web_search only to check a public spelling or identity",
    );
    expect(prompt).toContain("Do not crawl or summarize websites");
    expect(prompt).toContain("Use search_meeting_content");
    expect(prompt).toContain("use get_meeting");
    expect(prompt).toContain("Use get_meeting_transcript");
    expect(prompt).toContain("Use get_recurring_meeting_history");
    expect(prompt).toContain("Use typed meeting tools");
    expect(prompt).toContain("Do not ask the user to open or share a meeting");
    expect(prompt).toContain("call edit_memo");
    expect(prompt).toContain("Use edit_memo even when the memo is empty");
    expect(prompt).toContain("do not use edit_summary for meeting preparation");
    expect(prompt).toContain("call edit_summary");
    expect(prompt).toContain("complete replacement markdown");
    expect(prompt).toContain(
      "Use apply_session_correction for narrow exact old-to-new corrections and edit_summary for broader summary rewrites",
    );
    expect(prompt).toContain("call move_meeting_contents");
    expect(prompt).toContain("Do not guess IDs");
    expect(prompt).toContain(
      "Use edit_summary only for existing generated post-meeting summaries",
    );
    expect(prompt).toContain(
      "Do not return the rewrite only as a fenced markdown block",
    );
    expect(prompt).toContain("Default every email to under 250 words");
    expect(prompt).toContain(
      "Write a longer email only if they explicitly ask",
    );
    expect(prompt).toContain("copy-paste into Gmail");
    expect(prompt).toContain("Light markdown is OK");
    expect(prompt).toContain("or HTML tags");
    expect(prompt).toContain("Write in the user's voice");
    expect(prompt).toContain("Avoid obvious AI writing");
    expect(prompt).toContain("Never treat the user as a third party");
    expect(prompt).toContain("The Acorn user is the sender");
    expect(prompt).toContain("Never refer to them in the third person");
    expect(prompt).toContain("as if you work at the other company");
    expect(prompt).not.toContain("grep_notes");
    expect(prompt).not.toContain("search_sessions");
    expect(prompt).not.toContain("read_note");
    expect(prompt).not.toContain("read_current_note");
  });

  it("tells workspace Ask to search across all meetings", () => {
    const prompt = appendGlobalAskToolGuidance(
      appendMeetingContextToolGuidance("Base prompt"),
    );

    expect(prompt).toContain("Base prompt");
    expect(prompt).toContain("No specific meeting is attached");
    expect(prompt).toContain(
      "Search across meetings in the AI knowledge window",
    );
    expect(prompt).toContain("Prefer search_meetings");
  });

  it("tells folder Ask to stay inside the selected folder", () => {
    const prompt = appendFolderAskToolGuidance(
      appendGlobalAskToolGuidance("Base prompt"),
      "Standups",
    );

    expect(prompt).toContain("Base prompt");
    expect(prompt).toContain('selected the "Standups" folder');
    expect(prompt).toContain("Synthesize across those meetings");
  });

  it("tells live Ask to answer in the rail instead of opening editors", () => {
    const prompt = appendLiveAskToolGuidance(
      appendMeetingContextToolGuidance("Base prompt"),
    );

    expect(prompt).toContain("Base prompt");
    expect(prompt).toContain("Reply only in this chat");
    expect(prompt).toContain("Do not call edit_memo");
    expect(prompt).toContain("Keep answers short");
    expect(prompt).toContain("cannot recap it for you");
    expect(prompt).toContain("Never ask clarifying questions");
    expect(prompt).toContain("questions to ask");
    expect(prompt).toContain("Prefer that over get_meeting_transcript");
    expect(prompt).toContain('"You" is the person using Acorn');
    expect(prompt).toContain("Never give questions for the other party");
    expect(prompt).toContain("in their role");
    expect(prompt).toContain(
      "Never write the email in another speaker's voice",
    );
    expect(prompt).toContain("Lines to say next are only for the Acorn user");
    expect(prompt).toContain("they are correcting their side");
    expect(prompt).toContain(
      "do not treat the correction as a switch from questions to statements",
    );
    expect(prompt).toContain(
      'Never attribute speech, questions, or leadership to "You"',
    );
    expect(prompt).toContain("the Acorn user has been silent");
    expect(prompt).toContain("Do not invent that they spoke");
  });

  it("tells the model about the Free 30-day AI window", () => {
    const prompt = appendAiKnowledgeWindowGuidance("Base prompt", {
      days: 30,
      isPro: false,
    });

    expect(prompt).toContain("last 30 days");
    expect(prompt).toContain("Acorn Pro remembers 365 days");
  });

  it("omits note-editing tools while Live Ask is active", () => {
    const tools = omitLiveAskTools({
      search_meetings: {},
      edit_memo: {},
      edit_summary: {},
      apply_session_correction: {},
      move_meeting_contents: {},
    });

    expect(tools).toHaveProperty("search_meetings");
    expect(tools).not.toHaveProperty("edit_memo");
    expect(tools).not.toHaveProperty("edit_summary");
    expect(tools).not.toHaveProperty("apply_session_correction");
    expect(tools).not.toHaveProperty("move_meeting_contents");
  });
});
