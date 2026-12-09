export type TalkTrackTip = {
  id: string;
  cue: string;
  line: string;
};

type Cue = {
  cue: string;
  line: string;
  matches: (text: string) => boolean;
};

const CUES: Cue[] = [
  {
    cue: "Price",
    line: "Agree it's a real cost, then tie it to the outcome they already want.",
    matches: (text) =>
      /\b(price|pricing|expensive|cost|budget|too much|cheaper)\b/.test(text),
  },
  {
    cue: "Not yet",
    line: "Ask what they still need to see before this is an easy yes.",
    matches: (text) =>
      /\b(think about it|not sure|maybe later|circle back|get back to you)\b/.test(
        text,
      ),
  },
  {
    cue: "Already have one",
    line: "Ask what that tool still makes them do by hand.",
    matches: (text) =>
      /\b(already (have|use|using)|we use|competitor|switch)\b/.test(text),
  },
  {
    cue: "Question",
    line: "Answer it in one sentence, then ask what would make this useful for them.",
    matches: (text) => text.includes("?"),
  },
];

export function talkTrackForLine(
  id: string,
  text: string,
): TalkTrackTip | null {
  const normalized = text.replace(/\s+/g, " ").trim().toLowerCase();
  if (normalized.length < 8) {
    return null;
  }

  const cue = CUES.find((candidate) => candidate.matches(normalized));
  if (!cue) {
    return null;
  }

  return { id, cue: cue.cue, line: cue.line };
}

export function isOtherSpeakerChannel(channel: string | undefined) {
  return channel === "RemoteParty";
}
