import {
  type Limits,
  llmGlobalRules,
  llmInstallRules,
  type ModelPrice,
} from "./config";
import { HttpError } from "./errors";
import { installKey, type Reservation, reserve, settle } from "./meter";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const DEFAULT_ANTHROPIC_VERSION = "2023-06-01";
const MIN_THINKING_BUDGET = 1024;

// Betas that unlock server-side tools, larger (pricier) context, or file storage.
const BLOCKED_BETA_PATTERNS = [
  /context-1m/i,
  /mcp/i,
  /code-execution/i,
  /computer-use/i,
  /files-api/i,
  /skills/i,
  /web-fetch/i,
  /web-search/i,
];
const DROPPED_FIELDS = ["mcp_servers", "container", "service_tier"];
const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "request-id",
  "cache-control",
];

export type AnthropicUsage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
};

/** Prices are USD per million tokens, so tokens × price is micro-USD. */
export function usageCostMicroUsd(
  usage: AnthropicUsage,
  price: ModelPrice,
): number {
  const input = (usage.input_tokens ?? 0) * price.inputPerMTok;
  const cacheWrite =
    (usage.cache_creation_input_tokens ?? 0) * price.inputPerMTok * 1.25;
  const cacheRead =
    (usage.cache_read_input_tokens ?? 0) * price.inputPerMTok * 0.1;
  const output = (usage.output_tokens ?? 0) * price.outputPerMTok;
  return Math.ceil(input + cacheWrite + cacheRead + output);
}

/** Upper-bound estimate charged up front: ~3 bytes per input token, every output token used. */
export function estimateCostMicroUsd(
  bodyBytes: number,
  maxTokens: number,
  price: ModelPrice,
): number {
  return Math.ceil(
    Math.ceil(bodyBytes / 3) * price.inputPerMTok +
      maxTokens * price.outputPerMTok,
  );
}

export function sanitizeMessagesBody(
  raw: unknown,
  installId: string,
  limits: Limits,
): {
  body: Record<string, unknown>;
  model: string;
  price: ModelPrice;
  maxTokens: number;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(
      400,
      "invalid_request",
      "The request body must be a JSON object.",
    );
  }
  const body = { ...(raw as Record<string, unknown>) };

  const model = typeof body.model === "string" ? body.model : "";
  const price = Object.hasOwn(limits.llm.allowedModels, model)
    ? limits.llm.allowedModels[model]
    : undefined;
  if (!price) {
    throw new HttpError(
      400,
      "model_not_allowed",
      `Acorn's included AI supports ${Object.keys(limits.llm.allowedModels).join(" and ")}. Add your own API key in Settings → AI to use other models.`,
    );
  }

  const requested =
    typeof body.max_tokens === "number" && Number.isFinite(body.max_tokens)
      ? Math.floor(body.max_tokens)
      : limits.llm.maxOutputTokens;
  const maxTokens = Math.max(
    1,
    Math.min(requested, limits.llm.maxOutputTokens),
  );
  body.max_tokens = maxTokens;

  const thinking = body.thinking as
    | { type?: unknown; budget_tokens?: unknown }
    | undefined;
  if (thinking && typeof thinking === "object" && thinking.type === "enabled") {
    const budget =
      typeof thinking.budget_tokens === "number"
        ? thinking.budget_tokens
        : maxTokens;
    const clamped = Math.min(Math.floor(budget), maxTokens - 1);
    if (clamped < MIN_THINKING_BUDGET) {
      delete body.thinking;
    } else {
      body.thinking = { ...thinking, budget_tokens: clamped };
    }
  }

  if (Array.isArray(body.tools)) {
    for (const tool of body.tools as Array<{ type?: unknown }>) {
      if (
        tool &&
        typeof tool === "object" &&
        tool.type !== undefined &&
        tool.type !== "custom"
      ) {
        throw new HttpError(
          400,
          "tool_not_allowed",
          "Acorn's included AI can't use Anthropic server tools.",
        );
      }
    }
  }

  for (const field of DROPPED_FIELDS) {
    delete body[field];
  }
  body.metadata = { user_id: installId };

  return { body, model, price, maxTokens };
}

export function filterBetaHeader(value: string | null): string | null {
  if (!value) {
    return null;
  }
  const allowed = value
    .split(",")
    .map((beta) => beta.trim())
    .filter(
      (beta) =>
        beta && !BLOCKED_BETA_PATTERNS.some((pattern) => pattern.test(beta)),
    );
  return allowed.length > 0 ? allowed.join(",") : null;
}

/** Tracks the running token usage reported in an Anthropic SSE stream. */
export class StreamUsageTracker {
  private buffer = "";
  readonly usage: AnthropicUsage = {};

  push(text: string): void {
    this.buffer += text;
    let newline = this.buffer.indexOf("\n");
    while (newline !== -1) {
      this.line(this.buffer.slice(0, newline).trim());
      this.buffer = this.buffer.slice(newline + 1);
      newline = this.buffer.indexOf("\n");
    }
  }

  private line(line: string): void {
    if (!line.startsWith("data:")) {
      return;
    }
    let event: {
      type?: string;
      message?: { usage?: AnthropicUsage };
      usage?: AnthropicUsage;
    };
    try {
      event = JSON.parse(line.slice(5).trim());
    } catch {
      return;
    }
    const usage =
      event.type === "message_start"
        ? event.message?.usage
        : event.type === "message_delta"
          ? event.usage
          : undefined;
    if (!usage) {
      return;
    }
    for (const key of [
      "input_tokens",
      "output_tokens",
      "cache_creation_input_tokens",
      "cache_read_input_tokens",
    ] as const) {
      if (typeof usage[key] === "number") {
        this.usage[key] = usage[key];
      }
    }
  }
}

function forwardedHeaders(upstream: Response): Headers {
  const headers = new Headers();
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) {
      headers.set(name, value);
    }
  }
  return headers;
}

export async function proxyAnthropicMessages(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  installId: string,
  limits: Limits,
): Promise<Response> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > limits.llm.maxRequestBytes) {
    throw new HttpError(
      413,
      "request_too_large",
      "This AI request is too large for Acorn's included AI.",
    );
  }
  const rawBytes = await request.arrayBuffer();
  if (rawBytes.byteLength > limits.llm.maxRequestBytes) {
    throw new HttpError(
      413,
      "request_too_large",
      "This AI request is too large for Acorn's included AI.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(rawBytes));
  } catch {
    throw new HttpError(
      400,
      "invalid_request",
      "The request body must be JSON.",
    );
  }

  const { body, price, maxTokens } = sanitizeMessagesBody(
    parsed,
    installId,
    limits,
  );
  const outgoing = JSON.stringify(body);
  const estimate = estimateCostMicroUsd(outgoing.length, maxTokens, price);

  const installRules = llmInstallRules(limits);
  const reservation = await reserve(
    env,
    installKey(installId),
    installRules.map((rule) => ({
      rule,
      amount: rule.unit === "spend" ? estimate : 1,
    })),
    llmGlobalRules(limits).map((rule) => ({ rule, amount: estimate })),
  );

  const headers = new Headers({
    "content-type": "application/json",
    "x-api-key": env.ANTHROPIC_API_KEY,
    "anthropic-version":
      request.headers.get("anthropic-version") ?? DEFAULT_ANTHROPIC_VERSION,
  });
  const beta = filterBetaHeader(request.headers.get("anthropic-beta"));
  if (beta) {
    headers.set("anthropic-beta", beta);
  }

  let upstream: Response;
  try {
    upstream = await fetch(ANTHROPIC_MESSAGES_URL, {
      method: "POST",
      headers,
      body: outgoing,
    });
  } catch {
    await settle(env, reservation, "spend", 0);
    throw new HttpError(
      502,
      "upstream_unreachable",
      "Acorn couldn't reach Claude. Try again in a moment.",
    );
  }

  if (!upstream.ok) {
    await settle(env, reservation, "spend", 0);
    return upstreamError(upstream);
  }

  if (
    upstream.headers.get("content-type")?.includes("text/event-stream") &&
    upstream.body
  ) {
    return streamWithMetering(upstream, env, ctx, reservation, price, estimate);
  }

  const text = await upstream.text();
  let usage: AnthropicUsage = {};
  try {
    usage = (JSON.parse(text) as { usage?: AnthropicUsage }).usage ?? {};
  } catch {
    usage = {};
  }
  const cost =
    usage.output_tokens === undefined
      ? estimate
      : usageCostMicroUsd(usage, price);
  ctx.waitUntil(settle(env, reservation, "spend", cost));
  return new Response(text, {
    status: upstream.status,
    headers: forwardedHeaders(upstream),
  });
}

function streamWithMetering(
  upstream: Response,
  env: Env,
  ctx: ExecutionContext,
  reservation: Reservation,
  price: ModelPrice,
  estimate: number,
): Response {
  const tracker = new StreamUsageTracker();
  const decoder = new TextDecoder();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      tracker.push(decoder.decode(chunk, { stream: true }));
      controller.enqueue(chunk);
    },
  });

  const finished = (upstream.body as ReadableStream<Uint8Array>)
    .pipeTo(writable)
    .then(
      () => true,
      () => false,
    );
  ctx.waitUntil(
    finished.then((complete) => {
      const seen = usageCostMicroUsd(tracker.usage, price);
      // A dropped client stream may still be billed upstream, so keep the reservation.
      const cost =
        complete && tracker.usage.output_tokens !== undefined
          ? seen
          : Math.max(seen, estimate);
      return settle(env, reservation, "spend", cost);
    }),
  );

  return new Response(readable, {
    status: upstream.status,
    headers: forwardedHeaders(upstream),
  });
}

async function upstreamError(upstream: Response): Promise<Response> {
  if (upstream.status === 401 || upstream.status === 403) {
    throw new HttpError(
      502,
      "upstream_misconfigured",
      "Acorn's AI service is misconfigured. Try again later.",
    );
  }
  if (upstream.status === 429 || upstream.status === 529) {
    throw new HttpError(
      503,
      "upstream_busy",
      "Claude is busy right now. Try again in a moment.",
      {
        "retry-after": upstream.headers.get("retry-after") ?? "10",
      },
    );
  }
  const text = (await upstream.text()).slice(0, 16_384);
  return new Response(text, {
    status: upstream.status,
    headers: forwardedHeaders(upstream),
  });
}
