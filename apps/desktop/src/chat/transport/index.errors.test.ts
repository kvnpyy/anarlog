import { createAnthropic } from "@ai-sdk/anthropic";
import type { UIMessageChunk } from "ai";
import { describe, expect, it, vi } from "vitest";

vi.mock("~/chat/context/live-transcript-snippet", () => ({
  getRecentLiveTranscriptContext: () => null,
}));

vi.mock("~/analytics", () => ({
  trackAnalyticsEvent: vi.fn(),
}));

import { CustomChatTransport } from "./index";

const WORKER_CAP_MESSAGE =
  "You've used today's included Acorn AI. It resets at midnight UTC, or add your own API key in Settings → AI.";

function transportFor(fetch: typeof globalThis.fetch) {
  const anthropic = createAnthropic({ apiKey: "acorn-hosted", fetch });
  return new CustomChatTransport(anthropic("claude-haiku-4-5"), {});
}

function send(transport: CustomChatTransport, text = "What happened?") {
  return transport.sendMessages({
    abortSignal: new AbortController().signal,
    chatId: "chat-1",
    messageId: undefined,
    messages: [{ id: "user-1", role: "user", parts: [{ type: "text", text }] }],
    trigger: "submit-message",
  });
}

async function readChunks(stream: ReadableStream<UIMessageChunk>) {
  const chunks: UIMessageChunk[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return chunks;
    }
    chunks.push(value);
  }
}

describe("CustomChatTransport errors", () => {
  it("streams the key server's cap message as the error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const transport = transportFor(
      async () =>
        new Response(
          JSON.stringify({
            type: "error",
            error: { type: "permission_error", message: WORKER_CAP_MESSAGE },
            acorn_code: "quota_exceeded",
          }),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
    );

    const chunks = await readChunks(await send(transport));

    expect(chunks[chunks.length - 1]).toEqual({
      type: "error",
      errorText: WORKER_CAP_MESSAGE,
    });
  });

  it("rejects with a readable message when an email draft request fails", async () => {
    const transport = new CustomChatTransport(
      createAnthropic({
        apiKey: "sk-ant-test",
        fetch: async () =>
          new Response(
            JSON.stringify({
              type: "error",
              error: {
                type: "authentication_error",
                message: "invalid x-api-key",
              },
            }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
      })("claude-haiku-4-5"),
      {},
      undefined,
      undefined,
      { senderName: "Kevin" },
    );

    await expect(
      send(transport, "Draft a follow-up email to the team"),
    ).rejects.toThrow(/^invalid x-api-key$/);
  });
});
