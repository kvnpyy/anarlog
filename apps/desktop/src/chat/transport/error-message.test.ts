import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { APICallError, generateText, RetryError } from "ai";
import { describe, expect, it } from "vitest";

import { chatErrorMessage } from "./error-message";

const WORKER_CAP_MESSAGE =
  "You've used today's included Acorn AI. It resets at midnight UTC, or add your own API key in Settings → AI.";

async function anthropicError(status: number, body: unknown) {
  const anthropic = createAnthropic({
    apiKey: "test-key",
    fetch: async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  });
  return generateText({
    model: anthropic("claude-haiku-4-5"),
    prompt: "Hi",
    maxRetries: 0,
  }).then(
    () => {
      throw new Error("expected the call to fail");
    },
    (error: unknown) => error,
  );
}

describe("chatErrorMessage", () => {
  it("shows the key server's message for a hosted cap", async () => {
    const error = await anthropicError(402, {
      type: "error",
      error: { type: "permission_error", message: WORKER_CAP_MESSAGE },
      acorn_code: "quota_exceeded",
    });

    expect(chatErrorMessage(error)).toBe(WORKER_CAP_MESSAGE);
  });

  it("shows the provider's message for a rejected API key", async () => {
    const error = await anthropicError(401, {
      type: "error",
      error: { type: "authentication_error", message: "invalid x-api-key" },
    });

    expect(chatErrorMessage(error)).toBe("invalid x-api-key");
  });

  it("shows OpenAI-style provider messages", async () => {
    const openai = createOpenAI({
      apiKey: "sk-test",
      fetch: async () =>
        new Response(
          JSON.stringify({
            error: {
              message: "Incorrect API key provided.",
              type: "invalid_request_error",
            },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
    });
    const error = await generateText({
      model: openai("gpt-4o-mini"),
      prompt: "Hi",
      maxRetries: 0,
    }).catch((caught: unknown) => caught);

    expect(chatErrorMessage(error)).toBe("Incorrect API key provided.");
  });

  it("unwraps retried rate limits to the last provider message", () => {
    const rateLimited = new APICallError({
      message: "Too many requests",
      url: "https://keys.example/v1/llm/anthropic/v1/messages",
      requestBodyValues: {},
      statusCode: 429,
      responseBody: JSON.stringify({
        type: "error",
        error: {
          type: "rate_limit_error",
          message: "Slow down — try again in a minute.",
        },
      }),
      isRetryable: true,
    });
    const error = new RetryError({
      message: "Failed after 3 attempts. Last error: Too many requests",
      reason: "maxRetriesExceeded",
      errors: [rateLimited, rateLimited, rateLimited],
    });

    expect(chatErrorMessage(error)).toBe("Slow down — try again in a minute.");
  });

  it("shows network failures without the error class name", async () => {
    const unreachable =
      "Couldn’t reach Acorn’s AI service. Check your internet connection, or add your own API key in Settings → AI.";
    const anthropic = createAnthropic({
      apiKey: "acorn-hosted",
      fetch: async () => {
        throw new Error(unreachable);
      },
    });
    const error = await generateText({
      model: anthropic("claude-haiku-4-5"),
      prompt: "Hi",
      maxRetries: 0,
    }).catch((caught: unknown) => caught);

    expect(chatErrorMessage(error)).toBe(unreachable);
  });

  it("falls back to a readable message for empty errors", () => {
    expect(chatErrorMessage(new Error(""))).toMatch(/try again/);
    expect(chatErrorMessage({})).toMatch(/try again/);
    expect(
      chatErrorMessage(
        new APICallError({
          message: "",
          url: "https://api.example",
          requestBodyValues: {},
          statusCode: 503,
          responseBody: "<html>Service Unavailable</html>",
        }),
      ),
    ).toBe("The AI provider returned an error (HTTP 503). Please try again.");
  });
});
