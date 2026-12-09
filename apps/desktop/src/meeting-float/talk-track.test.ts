import { describe, expect, it } from "vitest";

import {
  isOtherSpeakerChannel,
  isRecorderChannel,
  parseTalkTrackReply,
  TALK_TRACK_COOLDOWN_MS,
  TALK_TRACK_MIN_NEW_CHARS,
  TALK_TRACK_QUIET_MS,
  talkTrackSampleReady,
} from "./talk-track";

const ready = {
  text: "Can you confirm the renewal date before we send this to procurement?",
  judgedText: "",
  now: 20_000,
  lastChangeAt: 20_000 - TALK_TRACK_QUIET_MS,
  lastShownAt: 0,
};

describe("talkTrackSampleReady", () => {
  it("waits until the other person has paused and said something substantial", () => {
    expect(talkTrackSampleReady(ready)).toBe(true);
    expect(
      talkTrackSampleReady({
        ...ready,
        lastChangeAt: ready.now - 1_000,
      }),
    ).toBe(false);
    expect(
      talkTrackSampleReady({
        ...ready,
        text: "x".repeat(TALK_TRACK_MIN_NEW_CHARS - 1),
      }),
    ).toBe(false);
  });

  it("does not ask again during the cooldown or for text already judged", () => {
    expect(
      talkTrackSampleReady({
        ...ready,
        lastShownAt: ready.now - 1_000,
      }),
    ).toBe(false);
    expect(
      talkTrackSampleReady({
        ...ready,
        lastShownAt: ready.now - TALK_TRACK_COOLDOWN_MS,
      }),
    ).toBe(true);
    expect(
      talkTrackSampleReady({
        ...ready,
        judgedText: ready.text,
      }),
    ).toBe(false);
  });
});

describe("parseTalkTrackReply", () => {
  it("drops an empty judgment and keeps one short line", () => {
    expect(parseTalkTrackReply("NONE")).toBeNull();
    expect(parseTalkTrackReply("none, they already covered it")).toBeNull();
    expect(parseTalkTrackReply("  ")).toBeNull();
    expect(parseTalkTrackReply('"Want me to confirm the renewal date?"')).toBe(
      "Want me to confirm the renewal date?",
    );
  });

  it("keeps the first sentence and ends on a word instead of an ellipsis", () => {
    expect(
      parseTalkTrackReply(
        "Confirm the renewal date. Also ask who signs the order.",
      ),
    ).toBe("Confirm the renewal date.");
    const long =
      "Can you confirm who needs to sign off before procurement sends the renewal and whether legal already reviewed the redlines";
    const fitted = parseTalkTrackReply(long);
    expect(fitted).not.toBeNull();
    expect(fitted!.length).toBeLessThanOrEqual(90);
    expect(fitted!.endsWith("...")).toBe(false);
    expect(fitted!.endsWith(" ")).toBe(false);
  });
});

describe("speaker channels", () => {
  it("only treats the other person as the cue, not the recording microphone", () => {
    expect(isOtherSpeakerChannel("RemoteParty")).toBe(true);
    expect(isOtherSpeakerChannel("DirectMic")).toBe(false);
    expect(isOtherSpeakerChannel("MixedCapture")).toBe(false);
    expect(isRecorderChannel("DirectMic")).toBe(true);
    expect(isRecorderChannel("RemoteParty")).toBe(false);
  });
});
