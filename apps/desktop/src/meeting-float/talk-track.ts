export const TALK_TRACK_QUIET_MS = 8_000;
export const TALK_TRACK_COOLDOWN_MS = 90_000;
export const TALK_TRACK_MIN_NEW_CHARS = 48;
// Three lines of the tip card. Longer replies are cut on a word, not with an ellipsis.
export const TALK_TRACK_MAX_CHARS = 90;

export function isOtherSpeakerChannel(channel: string | undefined) {
  return channel === "RemoteParty";
}

export function isRecorderChannel(channel: string | undefined) {
  return channel === "DirectMic";
}

// Wait until the other person has paused, and until enough new words have
// arrived, so a live transcript does not ask for a tip on every partial line.
export function talkTrackSampleReady({
  text,
  judgedText,
  now,
  lastChangeAt,
  lastShownAt,
}: {
  text: string;
  judgedText: string;
  now: number;
  lastChangeAt: number;
  lastShownAt: number;
}) {
  if (lastShownAt > 0 && now - lastShownAt < TALK_TRACK_COOLDOWN_MS) {
    return false;
  }
  if (now - lastChangeAt < TALK_TRACK_QUIET_MS) {
    return false;
  }
  const fresh = text.startsWith(judgedText)
    ? text.slice(judgedText.length)
    : text;
  return fresh.replace(/\s+/g, " ").trim().length >= TALK_TRACK_MIN_NEW_CHARS;
}

export function parseTalkTrackReply(reply: string) {
  const text = reply
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["']|["']$/g, "");
  if (!text || /^none\b/i.test(text)) {
    return null;
  }
  const sentence = text.split(/(?<=[.!?])\s+/)[0] ?? text;
  return fitTalkTrackLine(sentence);
}

function fitTalkTrackLine(sentence: string) {
  if (sentence.length <= TALK_TRACK_MAX_CHARS) {
    return sentence;
  }
  const shortened = sentence.slice(0, TALK_TRACK_MAX_CHARS + 1);
  const boundary = shortened.lastIndexOf(" ");
  const fitted = (boundary > 40 ? shortened.slice(0, boundary) : shortened)
    .trim()
    .replace(/[,:;.-]+$/, "");
  return fitted.length > 0 ? fitted : null;
}
