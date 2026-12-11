import { waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LIMITS } from "../src/config";
import {
  filterBetaHeader,
  sanitizeMessagesBody,
  StreamUsageTracker,
  usageCostMicroUsd,
} from "../src/llm";
import {
  call,
  globalUsage,
  mockFetch,
  postJson,
  registerInstall,
  SPEND_DAY,
  usage,
  withLimits,
} from "./helpers";

const PATH = "/v1/llm/anthropic/v1/messages";
const HAIKU = DEFAULT_LIMITS.llm.allowedModels["claude-haiku-4-5"];

function messages(overrides: Record<string, unknown> = {}) {
  return {
    model: "claude-haiku-4-5",
    max_tokens: 1000,
    messages: [{ role: "user", content: "Summarize my meeting." }],
    ...overrides,
  };
}

function anthropicJson(usage: Record<string, number>) {
  return Response.json(
    {
      id: "msg_1",
      type: "message",
      content: [{ type: "text", text: "ok" }],
      usage,
    },
    { headers: { "request-id": "req_1", "x-should-not-leak": "1" } },
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("sanitizeMessagesBody", () => {
  it("only allows the hosted models", () => {
    expect(() =>
      sanitizeMessagesBody(
        messages({ model: "claude-opus-4-1" }),
        "i",
        DEFAULT_LIMITS,
      ),
    ).toThrowError(/Add your own API key/);
  });

  it("clamps output, thinking, and strips paid server features", () => {
    const { body, maxTokens } = sanitizeMessagesBody(
      messages({
        max_tokens: 64_000,
        thinking: { type: "enabled", budget_tokens: 50_000 },
        mcp_servers: [{ url: "https://x" }],
        container: "c",
        service_tier: "priority",
        metadata: { user_id: "spoofed" },
      }),
      "install-1",
      DEFAULT_LIMITS,
    );
    expect(maxTokens).toBe(DEFAULT_LIMITS.llm.maxOutputTokens);
    expect(body.max_tokens).toBe(DEFAULT_LIMITS.llm.maxOutputTokens);
    expect(body.thinking).toEqual({
      type: "enabled",
      budget_tokens: DEFAULT_LIMITS.llm.maxOutputTokens - 1,
    });
    expect(body).not.toHaveProperty("mcp_servers");
    expect(body).not.toHaveProperty("container");
    expect(body).not.toHaveProperty("service_tier");
    expect(body.metadata).toEqual({ user_id: "install-1" });
  });

  it("drops a thinking budget that no longer fits", () => {
    const { body } = sanitizeMessagesBody(
      messages({
        max_tokens: 800,
        thinking: { type: "enabled", budget_tokens: 4000 },
      }),
      "i",
      DEFAULT_LIMITS,
    );
    expect(body).not.toHaveProperty("thinking");
  });

  it("rejects Anthropic server tools but allows custom tools", () => {
    expect(() =>
      sanitizeMessagesBody(
        messages({
          tools: [{ type: "web_search_20250305", name: "web_search" }],
        }),
        "i",
        DEFAULT_LIMITS,
      ),
    ).toThrowError(/server tools/);
    expect(() =>
      sanitizeMessagesBody(
        messages({
          tools: [{ name: "lookup", input_schema: { type: "object" } }],
        }),
        "i",
        DEFAULT_LIMITS,
      ),
    ).not.toThrow();
  });

  it("filters expensive betas", () => {
    expect(
      filterBetaHeader(
        "context-1m-2025-08-07, interleaved-thinking-2025-05-14,mcp-client-2025-04-04",
      ),
    ).toBe("interleaved-thinking-2025-05-14");
    expect(filterBetaHeader("web-search-2025-03-05")).toBeNull();
  });
});

describe("usage accounting", () => {
  it("prices cache reads and writes", () => {
    expect(
      usageCostMicroUsd(
        {
          input_tokens: 1000,
          output_tokens: 100,
          cache_creation_input_tokens: 1000,
          cache_read_input_tokens: 1000,
        },
        HAIKU,
      ),
    ).toBe(1000 + 500 + 1250 + 100);
  });

  it("reads usage from split SSE chunks", () => {
    const tracker = new StreamUsageTracker();
    tracker.push(
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tok',
    );
    tracker.push(
      'ens":2000,"output_tokens":1}}}\n\nevent: message_delta\ndata: {"type":"message_delta","usage":',
    );
    tracker.push('{"output_tokens":100}}\n\n');
    expect(tracker.usage).toEqual({ input_tokens: 2000, output_tokens: 100 });
  });
});

describe("LLM proxy", () => {
  it("forwards with the server key and settles the real cost", async () => {
    const { installId, token } = await registerInstall();
    const fetchSpy = mockFetch(() =>
      anthropicJson({ input_tokens: 1000, output_tokens: 500 }),
    );

    const { response } = await call(
      PATH,
      postJson(token, messages(), {
        "anthropic-beta": "context-1m-2025-08-07",
        "x-api-key": "acorn-hosted",
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("request-id")).toBe("req_1");
    expect(response.headers.has("x-should-not-leak")).toBe(false);

    const upstream = fetchSpy.mock.calls[0];
    const upstreamRequest = new Request(upstream[0], upstream[1]);
    expect(upstreamRequest.url).toBe("https://api.anthropic.com/v1/messages");
    expect(upstreamRequest.headers.get("x-api-key")).toBe("test-anthropic-key");
    expect(upstreamRequest.headers.has("authorization")).toBe(false);
    expect(upstreamRequest.headers.has("anthropic-beta")).toBe(false);
    expect(await upstreamRequest.json()).toMatchObject({
      metadata: { user_id: installId },
    });

    expect((await usage(installId, [SPEND_DAY]))["llm:spend:day"]).toBe(
      1000 * 1 + 500 * 5,
    );
  });

  it("returns Anthropic-shaped errors for disallowed models without calling upstream", async () => {
    const { token } = await registerInstall();
    const fetchSpy = mockFetch(() => anthropicJson({}));
    const { response } = await call(
      PATH,
      postJson(token, messages({ model: "claude-opus-4-1" })),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      type: "error",
      error: { type: "invalid_request_error" },
      acorn_code: "model_not_allowed",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("meters streamed responses after the stream finishes", async () => {
    const { installId, token } = await registerInstall();
    const encoder = new TextEncoder();
    mockFetch(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":2000,"output_tokens":1}}}\n\n',
                ),
              );
              controller.enqueue(
                encoder.encode(
                  'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":100}}\n\n',
                ),
              );
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );

    const { response, ctx } = await call(
      PATH,
      postJson(token, messages({ stream: true })),
      undefined,
      {
        waitForBackground: false,
      },
    );
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(await response.text()).toContain("message_delta");
    await waitOnExecutionContext(ctx);

    expect((await usage(installId, [SPEND_DAY]))["llm:spend:day"]).toBe(
      2000 * 1 + 100 * 5,
    );
  });

  it("rate limits bursts with 429 and Retry-After", async () => {
    const limited = withLimits({ llm: { requestsPerMinute: 2 } });
    const { token } = await registerInstall(limited);
    mockFetch(() => anthropicJson({ input_tokens: 10, output_tokens: 10 }));

    for (let i = 0; i < 2; i++) {
      expect(
        (await call(PATH, postJson(token, messages()), limited)).response
          .status,
      ).toBe(200);
    }
    const { response } = await call(PATH, postJson(token, messages()), limited);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(await response.json()).toMatchObject({
      error: { type: "rate_limit_error" },
      acorn_code: "rate_limited",
    });
  });

  it("stops at the daily spend cap with 402 and no upstream call", async () => {
    const capped = withLimits({ llm: { freeDailyMicroUsd: 8_000 } });
    const { installId, token } = await registerInstall(capped);
    const fetchSpy = mockFetch(() =>
      anthropicJson({ input_tokens: 1000, output_tokens: 500 }),
    );

    // Estimate is ~bytes/3 input + 1000 output tokens at Haiku prices, about 5,050 micro-USD.
    expect(
      (await call(PATH, postJson(token, messages()), capped)).response.status,
    ).toBe(200);
    expect((await usage(installId, [SPEND_DAY]))["llm:spend:day"]).toBe(3500);

    const { response } = await call(PATH, postJson(token, messages()), capped);
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({
      error: { type: "permission_error" },
      acorn_code: "quota_exceeded",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((await usage(installId, [SPEND_DAY]))["llm:spend:day"]).toBe(3500);
  });

  it("gives Pro installs the higher cap", async () => {
    const capped = withLimits({
      llm: { freeDailyMicroUsd: 1_000, proDailyMicroUsd: 100_000 },
    });
    const { installId, token } = await registerInstall(capped);
    mockFetch(() => anthropicJson({ input_tokens: 10, output_tokens: 10 }));

    expect(
      (await call(PATH, postJson(token, messages()), capped)).response.status,
    ).toBe(402);
    const { env } = await import("cloudflare:workers");
    await env.LIMITER.getByName(`install:${installId}`).grantPro(30);
    expect(
      (await call(PATH, postJson(token, messages()), capped)).response.status,
    ).toBe(200);
  });

  it("enforces the global cap and refunds the install's reservation", async () => {
    const before = (await globalUsage([SPEND_DAY]))["llm:spend:day"];
    const capped = withLimits({ llm: { globalDailyMicroUsd: before + 100 } });
    const { installId, token } = await registerInstall(capped);
    const fetchSpy = mockFetch(() => anthropicJson({}));

    const { response } = await call(PATH, postJson(token, messages()), capped);
    expect(response.status).toBe(402);
    expect(
      ((await response.json()) as { error: { message: string } }).error.message,
    ).toMatch(/at capacity/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await usage(installId, [SPEND_DAY]))["llm:spend:day"]).toBe(0);
    expect((await globalUsage([SPEND_DAY]))["llm:spend:day"]).toBe(before);
  });

  it("refunds and hides upstream auth failures", async () => {
    const { installId, token } = await registerInstall();
    mockFetch(() =>
      Response.json(
        { type: "error", error: { type: "authentication_error" } },
        { status: 401 },
      ),
    );

    const { response } = await call(PATH, postJson(token, messages()));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      acorn_code: "upstream_misconfigured",
    });
    expect((await usage(installId, [SPEND_DAY]))["llm:spend:day"]).toBe(0);
  });
});
