import type { LimitDenial } from "./limits";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export function errorResponse(error: HttpError): Response {
  return Response.json(
    { error: { code: error.code, message: error.message } },
    { status: error.status, headers: error.headers },
  );
}

export type LimitScope = "install" | "global" | "ip";

/**
 * Short windows (minute/hour) answer 429 with Retry-After so clients back off
 * and retry. Daily and monthly caps answer 402 so clients stop and tell the
 * user instead of retrying for hours.
 */
export function limitError(denial: LimitDenial, scope: LimitScope): HttpError {
  const shortWindow = denial.window === "minute" || denial.window === "hour";
  const status = shortWindow ? 429 : 402;
  const code = shortWindow ? "rate_limited" : "quota_exceeded";
  return new HttpError(status, code, limitMessage(denial, scope), {
    "retry-after": String(denial.retryAfterSeconds),
  });
}

function limitMessage(denial: LimitDenial, scope: LimitScope): string {
  const period = denial.window === "month" ? "this month" : "today";
  const resets =
    denial.window === "month"
      ? "It resets on the 1st (UTC)"
      : "It resets at midnight UTC";

  if (scope === "global") {
    if (denial.rule.startsWith("stt:")) {
      return "Acorn's included transcription is at capacity today. Try again later, or add your own Deepgram key in Settings → Transcription.";
    }
    if (denial.rule.startsWith("email:")) {
      return "Acorn can't send more emails today. Share the code instead, or try again tomorrow.";
    }
    if (denial.rule.startsWith("registrations:")) {
      return "Acorn can't set up new installs right now. Try again later.";
    }
    return "Acorn's included AI is at capacity today. Try again later, or add your own API key in Settings → AI.";
  }

  if (scope === "ip") {
    return "Too many new Acorn installs from this network today. Try again tomorrow.";
  }

  switch (denial.rule) {
    case "llm:requests:minute":
    case "llm:requests:hour":
      return "You're sending AI requests too quickly. Wait a moment and try again.";
    case "llm:spend:day":
    case "llm:spend:month":
      return `You've used ${period}'s included Acorn AI. ${resets}, or add your own API key in Settings → AI.`;
    case "stt:connections:hour":
      return "Transcription reconnected too many times this hour. Wait a few minutes and try again.";
    case "stt:seconds:day":
    case "stt:seconds:month":
      return `You've used ${period}'s included transcription. ${resets}, or add your own Deepgram key in Settings → Transcription.`;
    case "email:day":
      return "You've sent the most Acorn emails allowed today. Share the code instead, or try again tomorrow.";
    case "invites:attempts:hour":
      return "Too many invite attempts. Try again in an hour.";
    case "google:requests:hour":
      return "Too many Google Calendar requests. Try again in a little while.";
    default:
      return "Acorn's usage limit was reached. Try again later.";
  }
}
