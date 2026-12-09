import { describe, expect, it } from "vitest";

import { isOtherSpeakerChannel, talkTrackForLine } from "./talk-track";

describe("talkTrackForLine", () => {
  it("offers a line when the other person asks about price", () => {
    expect(
      talkTrackForLine("segment-1", "This is more expensive than we budgeted"),
    ).toEqual({
      id: "segment-1",
      cue: "Price",
      line: "Agree it's a real cost, then tie it to the outcome they already want.",
    });
  });

  it("ignores short lines and your own microphone", () => {
    expect(talkTrackForLine("segment-1", "Okay")).toBeNull();
    expect(isOtherSpeakerChannel("DirectMic")).toBe(false);
    expect(isOtherSpeakerChannel("RemoteParty")).toBe(true);
    expect(isOtherSpeakerChannel("MixedCapture")).toBe(false);
  });
});
