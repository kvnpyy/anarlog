export const TALK_TRACK_QUIET_MS = 8_000;
export const TALK_TRACK_COOLDOWN_MS = 90_000;
export const TALK_TRACK_MIN_NEW_CHARS = 48;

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
  if (!text || /^none\b/i.test(text) || text.length > 160) {
    return null;
  }
  return text;
}
