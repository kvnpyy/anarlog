import { describe, expect, it } from "vitest";

import {
  applyTalkTrackLiveUpdate,
  buildTalkTrackPrompt,
  buildTalkTrackTranscriptSnapshot,
  createTalkTrackHostState,
  filterEchoRecorderSegments,
  formatTalkTrackTranscriptLines,
  isOtherSpeakerChannel,
  isRecorderChannel,
  isRecorderEchoOfRemote,
  parseTalkTrackReply,
  recordTalkTrackShown,
  remoteFreshCharCount,
  TALK_TRACK_MAX_CHARS,
  TALK_TRACK_MAX_STALE_MS,
  TALK_TRACK_MIN_NEW_CHARS,
  TALK_TRACK_QUIET_MS,
  talkTrackGenerateRequestOptions,
  talkTrackSampleReady,
  trimTalkTrackParticipantNames,
  type TalkTrackSegment,
} from "./talk-track";

const seg = (
  partial: Partial<TalkTrackSegment> & Pick<TalkTrackSegment, "id" | "text">,
): TalkTrackSegment => ({
  start_ms: 0,
  end_ms: 1_000,
  key: { channel: "RemoteParty" },
  ...partial,
});

describe("talkTrackSampleReady", () => {
  const discoveryRemote =
    "Honestly we like the product, but my only hesitation is our VP of Finance froze new software spend until Q2 unless it replaces an existing tool.";

  it("waits until the other person has paused and said something substantial", () => {
    const segments = [
      seg({
        id: "r1",
        text: discoveryRemote,
        end_ms: 12_000,
      }),
    ];
    const now = 20_000;
    expect(
      talkTrackSampleReady({
        segments,
        judgedRemoteEndMs: -1,
        now,
        lastRemoteChangeAt: now - TALK_TRACK_QUIET_MS,
        lastShownAt: 0,
      }),
    ).toBe(true);
    expect(
      talkTrackSampleReady({
        segments,
        judgedRemoteEndMs: -1,
        now,
        lastRemoteChangeAt: now - 1_000,
        lastShownAt: 0,
      }),
    ).toBe(false);
    expect(
      talkTrackSampleReady({
        segments: [
          seg({ id: "short", text: "x".repeat(TALK_TRACK_MIN_NEW_CHARS - 1) }),
        ],
        judgedRemoteEndMs: -1,
        now,
        lastRemoteChangeAt: now - TALK_TRACK_QUIET_MS,
        lastShownAt: 0,
      }),
    ).toBe(false);
  });

  it("does not ask again during the cooldown", () => {
    const segments = [
      seg({
        id: "r1",
        text: "Can you confirm the renewal date before we send this to procurement?",
        end_ms: 12_000,
      }),
    ];
    const now = 20_000;
    expect(
      talkTrackSampleReady({
        segments,
        judgedRemoteEndMs: -1,
        now,
        lastRemoteChangeAt: now - TALK_TRACK_QUIET_MS,
        lastShownAt: now - 1_000,
      }),
    ).toBe(false);
  });

  it("does not re-fire on stale remote text after the cooldown", () => {
    const segments = [
      seg({
        id: "r1",
        text: "Can you confirm the renewal date before we send this to procurement?",
        end_ms: 20_000,
      }),
    ];
    expect(
      talkTrackSampleReady({
        segments,
        judgedRemoteEndMs: -1,
        now: 110_000,
        lastRemoteChangeAt: 20_000,
        lastShownAt: 20_000,
      }),
    ).toBe(false);
    expect(110_000 - 20_000).toBeGreaterThan(TALK_TRACK_MAX_STALE_MS);
  });

  it("ignores tiny remote additions after a long remote history", () => {
    const longBase =
      "We have been evaluating three vendors for our Q3 rollout and our main concern is single sign-on with Okta and whether we can get SOC 2 Type II documentation before legal signs off. ".repeat(
        4,
      );
    const segments = [
      seg({ id: "long", text: longBase, end_ms: 10_000 }),
      seg({ id: "uh", text: "Uh-huh.", end_ms: 20_000 }),
    ];
    expect(
      talkTrackSampleReady({
        segments,
        judgedRemoteEndMs: 10_000,
        now: 30_000,
        lastRemoteChangeAt: 28_000,
        lastShownAt: 0,
      }),
    ).toBe(false);
    expect(remoteFreshCharCount(segments, 10_000)).toBeLessThan(
      TALK_TRACK_MIN_NEW_CHARS,
    );
  });
});

describe("applyTalkTrackLiveUpdate", () => {
  it("schedules a judge when the recorder speaks during the quiet window", () => {
    let state = createTalkTrackHostState("session-1");
    const remote = seg({
      id: "1",
      text: "Before we move forward, what is the annual renewal date and is there an auto-renewal clause?",
      end_ms: 5_000,
    });
    state = applyTalkTrackLiveUpdate(state, {
      liveActive: true,
      sessionId: "session-1",
      segments: [remote],
      now: 1_000,
    }).state;

    const withAnswer = applyTalkTrackLiveUpdate(state, {
      liveActive: true,
      sessionId: "session-1",
      segments: [
        remote,
        seg({
          id: "2",
          key: { channel: "DirectMic" },
          text: "Great question—the renewal date is March 15th and there is no auto-renewal, it's opt-in.",
          end_ms: 12_000,
        }),
      ],
      now: 9_000,
    });

    expect(withAnswer.scheduleJudgeInMs).toBe(TALK_TRACK_QUIET_MS);
    expect(withAnswer.state.pending?.segments).toHaveLength(2);
  });

  it("clears per-meeting state when the meeting ends or session changes", () => {
    let state = {
      ...createTalkTrackHostState("session-a"),
      judgedRemoteEndMs: 5_000,
      priorTips: ["Confirm the renewal date."],
    };
    state = recordTalkTrackShown(state, {
      segments: [seg({ id: "r", text: "Renewal?", end_ms: 5_000 })],
      line: "Confirm the renewal date.",
      now: 10_000,
    });

    const ended = applyTalkTrackLiveUpdate(state, {
      liveActive: false,
      sessionId: "session-a",
      segments: [],
      now: 11_000,
    });
    expect(ended.state.sessionId).toBeNull();
    expect(ended.state.priorTips).toEqual([]);

    const switched = applyTalkTrackLiveUpdate(state, {
      liveActive: true,
      sessionId: "session-b",
      segments: [
        seg({
          id: "n",
          text: "New meeting question about budgets for Q3?",
          end_ms: 1_000,
        }),
      ],
      now: 12_000,
    });
    expect(switched.state.sessionId).toBe("session-b");
    expect(switched.state.priorTips).toEqual([]);
    expect(switched.state.judgedRemoteEndMs).toBe(-1);
  });
});

describe("formatTalkTrackTranscriptLines", () => {
  it("keeps remote speakers separate and ordered by time", () => {
    const lines = formatTalkTrackTranscriptLines([
      seg({
        id: "1",
        text: "I think we should launch on Tuesday.",
        end_ms: 1_000,
        key: { channel: "RemoteParty", speaker_index: 0 },
      }),
      seg({
        id: "2",
        text: "Wait, QA hasn't signed off on the iOS build yet, I don't think Tuesday is realistic.",
        end_ms: 2_000,
        key: { channel: "RemoteParty", speaker_index: 1 },
      }),
      seg({
        id: "3",
        text: "Sounds good, I'll update the release ticket.",
        end_ms: 3_000,
        key: { channel: "DirectMic" },
      }),
    ]);
    expect(lines[0]).toMatch(/^Speaker 1:/);
    expect(lines[1]).toMatch(/^Speaker 2:/);
    expect(lines[2]).toMatch(/^You:/);
  });
});

describe("buildTalkTrackPrompt", () => {
  it("includes profile, meeting, transcript, and prior tips without inventing fields", () => {
    const interviewQuestion =
      "Tell me about a time you disagreed with an engineering lead on architecture and how you resolved it.";
    const { prompt } = buildTalkTrackPrompt({
      segments: [
        seg({ id: "q", text: interviewQuestion, end_ms: 2_000 }),
        seg({
          id: "a",
          key: { channel: "DirectMic" },
          text: "Sure, at my last company we debated moving from a monolith to event-driven workers.",
          end_ms: 3_000,
        }),
      ],
      profile: {
        name: "Alex Kim",
        role: "Candidate",
        department: "",
        context: "Software engineer interviewing for a staff role.",
      },
      meeting: {
        title: "Staff engineer interview",
        participantNames: ["Jordan Lee"],
      },
      priorTips: [],
    });
    expect(prompt).toContain("<<YOU>>");
    expect(prompt).toContain("Alex Kim");
    expect(prompt).toContain("<<RECENT TRANSCRIPT>>");
    expect(prompt).toContain("You:");
    expect(prompt).toContain("Speaker 1:");
    expect(prompt).not.toContain("Other person:");
    expect(prompt).not.toContain("Jordan@");
  });

  it("omits empty profile and participant sections", () => {
    const { prompt } = buildTalkTrackPrompt({
      segments: [
        seg({ id: "r", text: "Quick ping about lunch tomorrow at noon?" }),
      ],
      profile: { name: "", role: "", department: "", context: "" },
      meeting: {},
      priorTips: [],
    });
    expect(prompt).not.toContain("<<YOU>>");
    expect(prompt).not.toContain("<<OTHERS>>");
  });
});

describe("echo detection", () => {
  it("drops speakerphone bleed from the recorder channel", () => {
    const remote =
      "We need the revised SOW with the updated payment milestones by Thursday at noon or legal won't review it before the holiday.";
    const segments = [
      seg({ id: "r", text: remote, end_ms: 1_000 }),
      seg({
        id: "e",
        key: { channel: "DirectMic" },
        text: "revised SOW with the updated payment milestones by Thursday at noon or legal won't review it before the holiday.",
        end_ms: 1_100,
      }),
    ];
    expect(isRecorderEchoOfRemote(segments[1]!.text, remote)).toBe(true);
    const filtered = filterEchoRecorderSegments(segments);
    expect(filtered.some((segment) => segment.id === "e")).toBe(false);
    expect(
      formatTalkTrackTranscriptLines(segments).some((line) =>
        line.startsWith("You:"),
      ),
    ).toBe(false);
  });
});

describe("parseTalkTrackReply", () => {
  it("drops an empty judgment, coaching, and keeps one short line", () => {
    expect(parseTalkTrackReply("NONE")).toBeNull();
    expect(parseTalkTrackReply("none, they already covered it")).toBeNull();
    expect(parseTalkTrackReply("  ")).toBeNull();
    expect(
      parseTalkTrackReply("Ask if your product can support Okta SSO."),
    ).toBeNull();
    expect(parseTalkTrackReply('"Want me to confirm the renewal date?"')).toBe(
      "Want me to confirm the renewal date?",
    );
  });

  it("keeps the first sentence and avoids mid-clause truncation", () => {
    expect(
      parseTalkTrackReply(
        "Confirm the renewal date. Also ask who signs the order.",
      ),
    ).toBe("Confirm the renewal date.");
    const long =
      "Ask them whether their security team needs SOC 2 Type II before legal reviews the MSA next week?";
    expect(parseTalkTrackReply(long)).toBeNull();
    const speakable =
      "I can send our SOC 2 report and confirm whether legal already reviewed the MSA.";
    const fitted = parseTalkTrackReply(speakable);
    expect(fitted).not.toBeNull();
    expect(fitted!.length).toBeLessThanOrEqual(TALK_TRACK_MAX_CHARS);
    expect(fitted!.endsWith("...")).toBe(false);
    expect(fitted!.endsWith(".")).toBe(true);
  });
});

describe("talkTrackGenerateRequestOptions", () => {
  it("allocates enough tokens and disables anthropic thinking for short replies", () => {
    expect(talkTrackGenerateRequestOptions()).toMatchObject({
      maxOutputTokens: expect.any(Number),
      providerOptions: {
        anthropic: {
          thinking: { type: "disabled" },
        },
      },
    });
    expect(talkTrackGenerateRequestOptions().maxOutputTokens).toBeGreaterThan(
      28,
    );
  });
});

describe("speaker channels", () => {
  it("only treats the other person as remote, not the recording microphone", () => {
    expect(isOtherSpeakerChannel("RemoteParty")).toBe(true);
    expect(isOtherSpeakerChannel("DirectMic")).toBe(false);
    expect(isOtherSpeakerChannel("MixedCapture")).toBe(false);
    expect(isRecorderChannel("DirectMic")).toBe(true);
    expect(isRecorderChannel("RemoteParty")).toBe(false);
  });
});

describe("buildTalkTrackTranscriptSnapshot", () => {
  it("tracks remote end times separately from a character window", () => {
    const snapshot = buildTalkTrackTranscriptSnapshot([
      seg({ id: "a", text: "Hello ".repeat(200), end_ms: 1_000 }),
      seg({
        id: "b",
        text: "New topic about the Austin offsite hotel block.",
        end_ms: 5_000,
      }),
    ]);
    expect(snapshot.remoteEndMs).toBe(5_000);
    expect(snapshot.fingerprint).toContain("b");
  });
});

describe("trimTalkTrackParticipantNames", () => {
  it("deduplicates and caps participant names", () => {
    expect(
      trimTalkTrackParticipantNames(["Alex", "Alex", " ", "Jordan"]),
    ).toEqual(["Alex", "Jordan"]);
  });
});
