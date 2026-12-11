import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BatchState, keyServerMessage } from "./batch";

vi.mock("@anlg/ui/components/ui/dancing-sticks", () => ({
  DancingSticks: () => null,
}));

vi.mock("~/stt/contexts", () => ({
  useListener: (selector: (state: unknown) => unknown) =>
    selector({ live: { amplitude: { mic: 0, speaker: 0 } } }),
}));

describe("BatchState", () => {
  afterEach(cleanup);

  it("identifies intentional batch transcription", () => {
    render(<BatchState requestedLiveTranscription={false} error={null} />);

    expect(screen.getByText("Batch transcription mode")).not.toBeNull();
    expect(
      screen.getByText(
        "Recording continues. Your transcript will be generated after you stop.",
      ),
    ).not.toBeNull();
  });

  it("explains transient fallback and reconnection", () => {
    render(
      <BatchState
        requestedLiveTranscription
        error={{ type: "connection_timeout" }}
      />,
    );

    expect(screen.getByText("Reconnecting live transcription")).not.toBeNull();
    expect(screen.getByText(/while we reconnect/)).not.toBeNull();
    expect(screen.getByText(/complete transcript/)).not.toBeNull();
  });

  it("does not promise reconnection after an authentication failure", () => {
    render(
      <BatchState
        requestedLiveTranscription
        error={{ type: "authentication_failed", provider: "Deepgram" }}
      />,
    );

    expect(screen.getByText("Live transcription stopped")).not.toBeNull();
    expect(screen.queryByText(/while we reconnect/)).toBeNull();
    expect(screen.getByText(/complete transcript/)).not.toBeNull();
  });

  it("does not retry a malformed provider endpoint", () => {
    render(
      <BatchState
        requestedLiveTranscription
        error={{
          type: "provider_configuration",
          provider: "Deepgram",
          message: "invalid endpoint",
        }}
      />,
    );

    expect(screen.getByText("Live transcription stopped")).not.toBeNull();
    expect(screen.queryByText(/while we reconnect/)).toBeNull();
    expect(screen.getByText(/provider is misconfigured/)).not.toBeNull();
  });

  it("shows Acorn's key server message when a hosted cap is hit", () => {
    render(
      <BatchState
        requestedLiveTranscription
        error={{
          type: "provider_configuration",
          provider: "Deepgram",
          message:
            'HTTP 402 Payment Required - {"error":{"code":"quota_exceeded","message":"You\'ve used today\'s included transcription. It resets at midnight UTC."}}',
        }}
      />,
    );

    expect(screen.getByText("Live transcription stopped")).not.toBeNull();
    expect(
      screen.getByText(/You've used today's included transcription/),
    ).not.toBeNull();
    expect(screen.queryByText(/provider is misconfigured/)).toBeNull();
  });
});

describe("keyServerMessage", () => {
  it("reads the message out of a wrapped key server error", () => {
    expect(
      keyServerMessage(
        'ConnectFailed(1/1, auth=false, status=Some(503), retryable=true, retry_after=None, HTTP 503 - {"error":{"code":"upstream_unavailable","message":"Transcription is \\"down\\"."}})',
      ),
    ).toBe('Transcription is "down"');
    expect(keyServerMessage("HTTP 404 Not Found - not json")).toBeNull();
    expect(keyServerMessage('{"error":{"code":"x"}}')).toBeNull();
  });
});
