import { describe, expect, it, vi } from "vitest";

import {
  applyTalkTrackLiveUpdate,
  buildTalkTrackTranscriptSnapshot,
  buildTalkTrackPrompt,
  createTalkTrackMeetingMetaLoader,
  createTalkTrackHostState,
  formatTalkTrackTranscriptLines,
  isRecorderEchoOfRemote,
  isTalkTrackShortAcknowledgement,
  parseTalkTrackReply,
  protectTalkTrackAbbreviations,
  splitTalkTrackSentences,
  talkTrackGenerateRequestOptions,
  talkTrackOverlapsPriorTip,
  talkTrackReplyHasUnsupportedNumbers,
  talkTrackSubstantiveUpdateInvalidatesJudge,
  TALK_TRACK_MAX_CHARS,
  TALK_TRACK_MAX_OUTPUT_TOKENS,
  TALK_TRACK_MEETING_META_TIMEOUT_MS,
  TALK_TRACK_SYSTEM_PROMPT,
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

describe("review 1: spoken line length", () => {
  it("accepts a complete sentence up to 110 characters without cutting", () => {
    const line =
      "Which analytics stack are you consolidating today so we can map how PulseBI would replace it?";
    expect(line.length).toBeGreaterThan(90);
    expect(line.length).toBeLessThanOrEqual(TALK_TRACK_MAX_CHARS);
    expect(parseTalkTrackReply(line)).toBe(line);
  });

  it("drops longer lines instead of truncating them", () => {
    const tooLong = `${"A".repeat(105)} longer tail that should never appear.`;
    expect(tooLong.length).toBeGreaterThan(TALK_TRACK_MAX_CHARS);
    expect(parseTalkTrackReply(tooLong)).toBeNull();
  });

  it("asks the model for at most about 80 characters and 12 words", () => {
    expect(TALK_TRACK_SYSTEM_PROMPT).toMatch(/12 words/i);
    expect(TALK_TRACK_SYSTEM_PROMPT).toMatch(/80 characters/i);
  });
});

describe("review 2: invalidate late in-flight tips", () => {
  it("invalidates when the recorder gives a substantive answer", () => {
    const remote = seg({
      id: "r",
      text: "Before we move forward, what is the annual renewal date and is there an auto-renewal clause?",
      end_ms: 5_000,
    });
    const before = buildSnapshot([remote]);
    const after = buildSnapshot([
      remote,
      seg({
        id: "a",
        key: { channel: "DirectMic" },
        text: "Great question—the renewal date is March 15th and there is no auto-renewal, it's opt-in.",
        end_ms: 12_000,
      }),
    ]);
    expect(
      talkTrackSubstantiveUpdateInvalidatesJudge(
        before,
        after,
        [remote],
        [
          remote,
          {
            id: "a",
            key: { channel: "DirectMic" },
            text: "Great question—the renewal date is March 15th and there is no auto-renewal, it's opt-in.",
            end_ms: 12_000,
          },
        ],
      ),
    ).toBe(true);
  });

  it("does not invalidate for short acknowledgements or unchanged text", () => {
    const remote = seg({
      id: "r",
      text: "Before we move forward, what is the annual renewal date and is there an auto-renewal clause?",
      end_ms: 5_000,
    });
    const before = buildSnapshot([remote]);
    const ack = seg({ id: "a", text: "Uh-huh.", end_ms: 6_000 });
    const after = buildSnapshot([remote, ack]);
    expect(
      talkTrackSubstantiveUpdateInvalidatesJudge(
        before,
        after,
        [remote],
        [remote, ack],
      ),
    ).toBe(false);
    expect(isTalkTrackShortAcknowledgement("Uh-huh.")).toBe(true);
    expect(
      applyTalkTrackLiveUpdate(createTalkTrackHostState("s"), {
        liveActive: false,
        sessionId: "s",
        segments: [],
        now: 1,
      }).invalidateJudge,
    ).toBe(true);
  });
});

describe("review 3: echo filter", () => {
  it("keeps a genuine answer near the question", () => {
    const remote = "Can we move it to Thursday at noon?";
    const recorder = "Yes, we can move it to Thursday at noon.";
    expect(
      isRecorderEchoOfRemote(recorder, remote, {
        recorderEndMs: 12_000,
        remoteEndMs: 11_500,
      }),
    ).toBe(false);
    expect(
      formatTalkTrackTranscriptLines([
        seg({ id: "r", text: remote, end_ms: 11_500 }),
        seg({
          id: "y",
          key: { channel: "DirectMic" },
          text: recorder,
          end_ms: 12_000,
        }),
      ]).some((line) => line.startsWith("You:")),
    ).toBe(true);
  });

  it("keeps a substantive confirmation minutes later", () => {
    const remote = "You want the Q2 budget by Friday?";
    const recorder =
      "Yes, I want the Q2 budget by Friday, let me send it right after this call.";
    expect(
      isRecorderEchoOfRemote(recorder, remote, {
        recorderEndMs: 320_000,
        remoteEndMs: 20_000,
      }),
    ).toBe(false);
  });

  it("removes near-verbatim speakerphone bleed within the time window", () => {
    const remote =
      "We need the revised SOW with the updated payment milestones by Thursday at noon or legal won't review it before the holiday.";
    const echo =
      "revised SOW with the updated payment milestones by Thursday at noon or legal won't review it before the holiday.";
    expect(
      isRecorderEchoOfRemote(echo, remote, {
        recorderEndMs: 10_500,
        remoteEndMs: 10_000,
      }),
    ).toBe(true);
  });
});

describe("review 4: prompt guidance", () => {
  it("states when to suggest a line and when to return NONE", () => {
    expect(TALK_TRACK_SYSTEM_PROMPT).toMatch(/question You have not answered/i);
    expect(TALK_TRACK_SYSTEM_PROMPT).toMatch(/blocker/i);
    expect(TALK_TRACK_SYSTEM_PROMPT).toMatch(/small talk/i);
    expect(TALK_TRACK_SYSTEM_PROMPT).toMatch(/Do not invent numbers/i);
    expect(TALK_TRACK_SYSTEM_PROMPT).toMatch(/output only the word NONE/i);
    expect(TALK_TRACK_SYSTEM_PROMPT).toMatch(/narration/i);
  });
});

describe("review 5: numbers check", () => {
  const context =
    "Their Enterprise tier is forty-eight thousand a year with a Friday deadline.";

  it("drops fabricated numeric metrics", () => {
    const fabricated =
      "Our p99 delivery latency dropped from 4 seconds to under 800 milliseconds.";
    expect(talkTrackReplyHasUnsupportedNumbers(fabricated, context)).toBe(true);
    expect(
      parseTalkTrackReply(fabricated, { contextText: context }),
    ).toBeNull();
  });

  it("allows numbers present in context with different formatting", () => {
    const line =
      "Can we keep the forty-eight thousand annual rate if we sign Friday?";
    const richContext =
      "Pricing is $48,000 per year and the deadline is Friday.";
    expect(talkTrackReplyHasUnsupportedNumbers(line, richContext)).toBe(false);
  });
});

describe("review 6: model token budget", () => {
  it("uses a larger output budget and no anthropic thinking option", () => {
    const options = talkTrackGenerateRequestOptions();
    expect(options.maxOutputTokens).toBe(TALK_TRACK_MAX_OUTPUT_TOKENS);
    expect(options.maxOutputTokens).toBe(200);
    expect(options).not.toHaveProperty("providerOptions");
  });
});

describe("review 7: meeting metadata loader", () => {
  it("keys in-flight loads by session and ignores stale results", async () => {
    vi.useFakeTimers();
    let resolveA: ((value: { title: string }) => void) | undefined;
    let resolveB: ((value: { title: string }) => void) | undefined;
    const loader = createTalkTrackMeetingMetaLoader((sessionId) => {
      if (sessionId === "A") {
        return new Promise((resolve) => {
          resolveA = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveB = resolve;
      });
    });

    const promiseA = loader.resolve("A");
    const promiseB = loader.resolve("B");
    resolveB?.({ title: "Session B title" });
    const metaB = await promiseB;
    expect(metaB.title).toBe("Session B title");

    resolveA?.({ title: "Session A title" });
    const metaA = await promiseA;
    expect(metaA.title).toBe("Session A title");
    expect(loader.peek("B")?.title).toBe("Session B title");
    vi.useRealTimers();
  });

  it("does not cache failures or block longer than the timeout", async () => {
    vi.useFakeTimers();
    const loader = createTalkTrackMeetingMetaLoader(
      () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error("db down")), 5_000);
        }),
    );
    const promise = loader.resolve("session-1");
    await vi.advanceTimersByTimeAsync(TALK_TRACK_MEETING_META_TIMEOUT_MS);
    await expect(promise).resolves.toEqual({});
    expect(loader.peek("session-1")).toBeUndefined();
    vi.useRealTimers();
  });
});

describe("review 8: context budget", () => {
  it("keeps meeting and profile headers while trimming oldest transcript lines", () => {
    const longLines = Array.from({ length: 40 }, (_, index) =>
      seg({
        id: `line-${index}`,
        text: `Discussion point ${index} about procurement, legal review, and renewal workflow details.`,
        end_ms: (index + 1) * 1_000,
      }),
    );
    const { prompt } = buildTalkTrackPrompt({
      segments: longLines,
      profile: {
        name: "Maya Chen",
        role: "Enterprise Account Executive",
        department: "Sales",
        context:
          "Selling PulseBI to a Northstar stakeholder evaluating Q2 rollout.",
      },
      meeting: {
        title: "Acme x Northstar Discovery",
        participantNames: ["Jordan Lee"],
        notesExcerpt: "Focus on replacement value before Q2 freeze.",
      },
      priorTips: [],
    });
    expect(prompt).toContain("<<MEETING>>");
    expect(prompt).toContain("<<YOU>>");
    expect(prompt).toContain("Maya Chen");
    expect(prompt.indexOf("<<MEETING>>")).toBeLessThan(
      prompt.indexOf("<<RECENT TRANSCRIPT>>"),
    );
  });
});

describe("review 9: prior tip overlap", () => {
  it("drops near-duplicate tips in code", () => {
    const prior =
      "Which existing tool could PulseBI replace to free up Q2 budget?";
    const next =
      "What analytics tool are you currently using that PulseBI could consolidate?";
    expect(talkTrackOverlapsPriorTip(next, [prior])).toBe(true);
    expect(
      parseTalkTrackReply(next, { priorTips: [prior], contextText: prior }),
    ).toBeNull();
  });

  it("still allows a clearly different tip on a related topic", () => {
    const prior =
      "Which existing tool could PulseBI replace to free up Q2 budget?";
    const different =
      "Who on your team signs off on analytics spend before procurement reviews contracts?";
    expect(talkTrackOverlapsPriorTip(different, [prior])).toBe(false);
  });
});

describe("review 10: smaller fixes", () => {
  it("does not split sentences on common abbreviations", () => {
    const sentence = "Let's check with Dr. Patel on Friday.";
    const { protectedText } = protectTalkTrackAbbreviations(sentence);
    expect(protectedText).not.toContain("Dr.");
    expect(splitTalkTrackSentences(sentence)).toEqual([sentence]);
    expect(parseTalkTrackReply(sentence)).toBe(sentence);
  });

  it("drops email-shaped participant names", () => {
    expect(
      trimTalkTrackParticipantNames([
        "Jordan Lee",
        "jordan@northstar.com",
        "Jordan Lee",
      ]),
    ).toEqual(["Jordan Lee"]);
  });
});

function buildSnapshot(segments: TalkTrackSegment[]) {
  return buildTalkTrackTranscriptSnapshot(segments);
}
