import type { DegradedError } from "@anlg/plugin-transcription";
import { DancingSticks } from "@anlg/ui/components/ui/dancing-sticks";

import { useListener } from "~/stt/contexts";

export function BatchState({
  requestedLiveTranscription,
  error,
}: {
  requestedLiveTranscription: boolean | null;
  error: DegradedError | null;
}) {
  const amplitude = useListener((state) => state.live.amplitude);
  const isFallbackFromLive = requestedLiveTranscription === true;
  const isReconnecting = isFallbackFromLive && isRetryable(error);
  const title = isFallbackFromLive
    ? isReconnecting
      ? "Reconnecting live transcription"
      : error
        ? "Live transcription stopped"
        : "Live transcription unavailable"
    : "Batch transcription mode";
  const description = isFallbackFromLive
    ? `${error ? `${degradedMessage(error)}. ` : ""}Recording continues${
        isReconnecting ? " while we reconnect" : ""
      }. A complete transcript will be generated after you stop.`
    : "Recording continues. Your transcript will be generated after you stop.";

  return (
    <div
      role="status"
      className="flex h-full min-h-[400px] flex-col items-center justify-center px-6 text-center"
    >
      <div className="mb-5">
        <DancingSticks
          amplitude={Math.min(Math.hypot(amplitude.mic, amplitude.speaker), 1)}
          color="#a3a3a3"
          height={36}
          width={80}
          stickWidth={3}
          gap={3}
        />
      </div>
      <div className="flex max-w-md flex-col gap-2">
        <p className="text-base font-medium">{title}</p>
        <p className="text-muted-foreground text-sm leading-relaxed">
          {description}
        </p>
      </div>
    </div>
  );
}

function isRetryable(error: DegradedError | null) {
  return (
    error !== null &&
    error.type !== "authentication_failed" &&
    error.type !== "provider_configuration"
  );
}

// Acorn's key server answers limits and outages with
// `{"error":{"code","message"}}`, which ends up inside the connect error.
export function keyServerMessage(message: string): string | null {
  const start = message.indexOf('{"error":{');
  if (start === -1) {
    return null;
  }
  const match = /"message":("(?:[^"\\]|\\.)*")/.exec(message.slice(start));
  if (!match) {
    return null;
  }
  try {
    const text: unknown = JSON.parse(match[1]);
    return typeof text === "string" && text ? text.replace(/\.$/, "") : null;
  } catch {
    return null;
  }
}

function degradedMessage(error: DegradedError): string {
  switch (error.type) {
    case "authentication_failed":
      return `Authentication failed (${error.provider})`;
    case "upstream_unavailable":
      return keyServerMessage(error.message) ?? error.message;
    case "connection_timeout":
      return "Transcription connection timed out";
    case "provider_configuration":
      return (
        keyServerMessage(error.message) ??
        `Transcription provider is misconfigured (${error.provider})`
      );
    case "stream_error":
      return "Transcription stream error";
  }
}
