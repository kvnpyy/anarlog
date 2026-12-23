import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type ListenerState = {
  live: {
    status: string;
    sessionId: string | null;
  };
  liveSegments: Array<{
    id: string;
    text: string;
    start_ms: number;
    end_ms: number;
    key: { channel: string; speaker_index?: number };
  }>;
};

const mocks = vi.hoisted(() => ({
  generateText: vi.fn(),
  talkTrackUpdate: vi.fn(async () => ({ status: "ok", data: null })),
  talkTrackHide: vi.fn(async () => ({ status: "ok", data: null })),
  listen: vi.fn(async () => vi.fn()),
  setSettingValue: vi.fn(async () => undefined),
  loadSessionContentSnapshot: vi.fn(async (_sessionId: string) => null),
  model: { id: "test-model" },
  listenerState: {
    live: {
      status: "idle",
      sessionId: null,
    },
    liveSegments: [],
  } as ListenerState,
  subscribers: [] as Array<(state: ListenerState) => void>,
  config: {
    talk_tracks_enabled: true,
    user_profile_name: "Alex Kim",
    user_profile_role: "Candidate",
    user_profile_department: "",
    user_profile_context: "",
  },
}));

vi.mock("ai", () => ({
  generateText: mocks.generateText,
}));

vi.mock("@anlg/plugin-windows", () => ({
  commands: {
    talkTrackUpdate: mocks.talkTrackUpdate,
    talkTrackHide: mocks.talkTrackHide,
  },
  events: {
    talkTrackDismiss: { listen: mocks.listen },
    talkTrackEnabled: { listen: mocks.listen },
  },
}));

vi.mock("~/session/content-queries", () => ({
  loadSessionContentSnapshot: mocks.loadSessionContentSnapshot,
}));

vi.mock("~/settings/queries", () => ({
  setSettingValue: mocks.setSettingValue,
}));

vi.mock("~/shared/config", () => ({
  useConfigValue: (key: string) =>
    mocks.config[key as keyof typeof mocks.config],
  useConfigValues: () => mocks.config,
}));

vi.mock("~/ai/hooks/useLLMConnection", () => ({
  useLanguageModel: () => mocks.model,
}));

vi.mock("~/store/zustand/listener/instance", () => ({
  listenerStore: {
    getState: () => mocks.listenerState,
    subscribe: (listener: (state: ListenerState) => void) => {
      mocks.subscribers.push(listener);
      return () => {
        mocks.subscribers = mocks.subscribers.filter(
          (entry: (state: ListenerState) => void) => entry !== listener,
        );
      };
    },
  },
}));

import { TALK_TRACK_QUIET_MS } from "./talk-track";
import { TalkTrackHost, TalkTrackModelBridge } from "./talk-track-host";

function emitListenerState() {
  for (const listener of mocks.subscribers) {
    listener(mocks.listenerState);
  }
}

function remoteSegment(
  id: string,
  text: string,
  end_ms: number,
  speaker_index = 0,
) {
  return {
    id,
    text,
    start_ms: end_ms - 500,
    end_ms,
    key: { channel: "RemoteParty", speaker_index },
  };
}

async function mountTalkTrackHost() {
  await act(async () => {
    render(
      <div>
        <TalkTrackModelBridge />
        <TalkTrackHost />
      </div>,
    );
  });
}

describe("TalkTrackHost", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.subscribers = [];
    mocks.listenerState = {
      live: { status: "idle", sessionId: null },
      liveSegments: [],
    } as ListenerState;
    mocks.generateText.mockResolvedValue({
      text: "I'd love to share how we measured whether that architecture change worked.",
    });
    mocks.loadSessionContentSnapshot.mockResolvedValue({
      title: "Staff engineer interview",
      rawMarkdown: "",
      participants: [{ name: "Jordan Lee" }],
    } as never);
    localStorage.setItem("acorn:talk-tracks-intro-seen", "1");
  });

  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("publishes a tip after quiet time with profile and meeting context", async () => {
    await mountTalkTrackHost();

    mocks.listenerState = {
      live: { status: "active", sessionId: "session-1" },
      liveSegments: [
        remoteSegment(
          "q",
          "Tell me about a time you disagreed with an engineering lead on architecture and how you resolved it.",
          2_000,
        ),
      ],
    } as ListenerState;
    await act(async () => {
      emitListenerState();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(TALK_TRACK_QUIET_MS);
    });

    expect(mocks.generateText).toHaveBeenCalledOnce();
    const call = mocks.generateText.mock.calls[0]![0];
    expect(call.prompt).toContain("Alex Kim");
    expect(call.prompt).toContain("Staff engineer interview");
    expect(call.prompt).toContain("<<RECENT TRANSCRIPT>>");
    expect(mocks.talkTrackUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "tip",
        line: expect.stringContaining("architecture"),
      }),
    );
  });

  it("drops a late in-flight tip when the recorder answers one second later", async () => {
    let resolveFirst: ((value: { text: string }) => void) | undefined;
    mocks.generateText.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );

    await mountTalkTrackHost();

    const longRemote =
      "Before we move forward, what is the annual renewal date and is there an auto-renewal clause in the contract?";
    mocks.listenerState = {
      live: { status: "active", sessionId: "session-1" },
      liveSegments: [remoteSegment("r1", longRemote, 5_000)],
    } as ListenerState;
    await act(async () => {
      emitListenerState();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TALK_TRACK_QUIET_MS);
    });
    expect(mocks.generateText).toHaveBeenCalledOnce();

    mocks.listenerState = {
      live: { status: "active", sessionId: "session-1" },
      liveSegments: [
        remoteSegment("r1", longRemote, 5_000),
        {
          id: "ans",
          text: "Great question—the renewal date is March 15th and there is no auto-renewal, it's opt-in.",
          start_ms: 9_000,
          end_ms: 12_000,
          key: { channel: "DirectMic" },
        },
      ],
    } as ListenerState;
    await act(async () => {
      emitListenerState();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
      resolveFirst?.({
        text: "Our renewal date is March fifteenth and there is no auto-renewal clause.",
      });
      await Promise.resolve();
    });

    expect(mocks.talkTrackUpdate).not.toHaveBeenCalled();
  });

  it("does not publish when a newer generation supersedes an in-flight judge", async () => {
    let resolveFirst: ((value: { text: string }) => void) | undefined;
    mocks.generateText
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ text: "NONE" });

    await mountTalkTrackHost();

    const longRemote =
      "Before we move forward, what is the annual renewal date and is there an auto-renewal clause in the contract?";
    mocks.listenerState = {
      live: { status: "active", sessionId: "session-1" },
      liveSegments: [remoteSegment("r1", longRemote, 5_000)],
    } as ListenerState;
    await act(async () => {
      emitListenerState();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TALK_TRACK_QUIET_MS);
    });
    expect(mocks.generateText).toHaveBeenCalledOnce();

    mocks.listenerState = {
      live: { status: "active", sessionId: "session-1" },
      liveSegments: [
        remoteSegment("r1", longRemote, 5_000),
        remoteSegment(
          "r2",
          "Also, can legal review the data processing addendum this week?",
          12_000,
          0,
        ),
      ],
    } as ListenerState;
    await act(async () => {
      emitListenerState();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TALK_TRACK_QUIET_MS);
    });
    expect(mocks.generateText).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveFirst?.({
        text: "Our renewal date is March fifteenth and there is no auto-renewal clause.",
      });
      await Promise.resolve();
      await vi.runOnlyPendingTimersAsync();
    });

    expect(mocks.talkTrackUpdate).not.toHaveBeenCalled();
    expect(mocks.generateText).toHaveBeenCalledTimes(2);
  });

  it("resets meeting state when the live session changes", async () => {
    await mountTalkTrackHost();

    const text =
      "Before we move forward, what is the annual renewal date and is there an auto-renewal clause?";
    mocks.listenerState = {
      live: { status: "active", sessionId: "session-a" },
      liveSegments: [remoteSegment("r1", text, 4_000)],
    } as ListenerState;
    await act(async () => {
      emitListenerState();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TALK_TRACK_QUIET_MS);
    });
    expect(mocks.generateText).toHaveBeenCalledOnce();
    expect(mocks.talkTrackUpdate).toHaveBeenCalled();

    mocks.generateText.mockClear();
    mocks.talkTrackUpdate.mockClear();

    mocks.listenerState = {
      live: { status: "active", sessionId: "session-b" },
      liveSegments: [
        remoteSegment(
          "n1",
          "Can you walk me through how you prioritize the billing migration against on-call escalations?",
          2_000,
        ),
      ],
    } as ListenerState;
    await act(async () => {
      emitListenerState();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TALK_TRACK_QUIET_MS);
    });

    expect(mocks.generateText).toHaveBeenCalledOnce();
    expect(mocks.generateText.mock.calls[0]![0].prompt).not.toMatch(
      /<<PRIOR TIPS THIS CALL>>\n/,
    );
  });

  it("loads meeting metadata on session start, not on every transcript update", async () => {
    await mountTalkTrackHost();

    mocks.listenerState = {
      live: { status: "active", sessionId: "session-1" },
      liveSegments: [remoteSegment("r1", "What is the renewal date?", 2_000)],
    } as ListenerState;
    await act(async () => {
      emitListenerState();
    });
    const loadsAfterStart = mocks.loadSessionContentSnapshot.mock.calls.length;

    for (let index = 2; index <= 6; index += 1) {
      mocks.listenerState = {
        live: { status: "active", sessionId: "session-1" },
        liveSegments: [
          remoteSegment("r1", "What is the renewal date?", 2_000),
          remoteSegment(
            `r${index}`,
            `Follow-up detail ${index} about legal review.`,
            index * 1_000,
          ),
        ],
      } as ListenerState;
      await act(async () => {
        emitListenerState();
      });
    }

    await act(async () => {
      await vi.advanceTimersByTimeAsync(TALK_TRACK_QUIET_MS);
    });

    expect(mocks.loadSessionContentSnapshot.mock.calls.length).toBe(
      loadsAfterStart,
    );
    expect(loadsAfterStart).toBeGreaterThan(0);
  });
});
