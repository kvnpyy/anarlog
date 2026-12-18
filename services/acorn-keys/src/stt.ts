import {
  type Limits,
  sttConnectionRule,
  sttGlobalRules,
  sttInstallRules,
} from "./config";
import { HttpError } from "./errors";
import {
  installKey,
  liveBilledSeconds,
  type Reservation,
  reconcileLiveBilling,
  refundReservedSeconds,
  reserve,
  settle,
} from "./meter";

const DEEPGRAM_LISTEN_URL = "https://api.deepgram.com/v1/listen";
// Acorn uploads 64 kbps mp3, so size / 8000 approximates the duration for the up-front reservation.
const ESTIMATE_BYTES_PER_SECOND_MP3 = 8_000;
const CLOSE_STREAM = '{"type":"CloseStream"}';

const PASSTHROUGH_PARAMS = new Set([
  "model",
  "language",
  "language_hint",
  "detect_language",
  "encoding",
  "sample_rate",
  "channels",
  "multichannel",
  "interim_results",
  "punctuate",
  "smart_format",
  "diarize",
  "utterances",
  "numerals",
  "filler_words",
  "dictation",
  "paragraphs",
  "profanity_filter",
  "measurements",
  "vad_events",
  "mip_opt_out",
  "endpointing",
  "utterance_end_ms",
  "no_delay",
  "keyterm",
  "keywords",
]);

// Paid add-ons: forwarded only when the client explicitly turns them off.
const FALSE_ONLY_PARAMS = new Set([
  "topics",
  "sentiment",
  "intents",
  "detect_entities",
  "summarize",
]);

/** Rebuilds the Deepgram URL from an allowlist. Drops `callback`, `provider`, add-ons, and anything unknown. */
export function upstreamListenUrl(requestUrl: URL, limits: Limits): URL {
  const upstream = new URL(DEEPGRAM_LISTEN_URL);
  for (const [key, value] of requestUrl.searchParams) {
    if (
      PASSTHROUGH_PARAMS.has(key) ||
      (FALSE_ONLY_PARAMS.has(key) && value === "false")
    ) {
      upstream.searchParams.append(key, value);
    }
  }
  const models = upstream.searchParams.getAll("model");
  if (
    models.length !== 1 ||
    !limits.stt.allowedModelPrefixes.some((prefix) =>
      models[0].startsWith(prefix),
    )
  ) {
    throw new HttpError(
      400,
      "model_not_allowed",
      "Acorn's included transcription supports Deepgram Nova models only. Add your own Deepgram key in Settings → Transcription to use others.",
    );
  }
  return upstream;
}

/** Deepgram bills multichannel audio once per channel. */
export function billedChannels(url: URL): number {
  if (url.searchParams.get("multichannel") !== "true") {
    return 1;
  }
  const channels = Number(url.searchParams.get("channels") ?? "1");
  return Number.isFinite(channels) && channels >= 1
    ? Math.min(Math.floor(channels), 8)
    : 1;
}

function pcmBytesPerSecond(url: URL): number | undefined {
  const encoding = url.searchParams.get("encoding")?.toLowerCase();
  const sampleRate = Number(url.searchParams.get("sample_rate") ?? "16000");
  const channels = Number(url.searchParams.get("channels") ?? "1");
  if (
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isFinite(channels) ||
    channels <= 0
  ) {
    return undefined;
  }
  const bytesPerSample =
    encoding === "linear32" || encoding === "flac32" ? 4 : 2;
  if (
    encoding === "linear16" ||
    encoding === "linear32" ||
    encoding === "flac" ||
    encoding === "flac32"
  ) {
    return sampleRate * channels * bytesPerSample;
  }
  return undefined;
}

/** Conservative byte rate for upfront batch quota checks (larger rate → shorter estimate). */
export function audioBytesPerSecondForEstimate(
  contentType: string | null,
  upstreamUrl: URL,
): number {
  const pcm = pcmBytesPerSecond(upstreamUrl);
  if (pcm !== undefined) {
    return pcm;
  }
  const type = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (type === "audio/wav" || type === "audio/x-wav") {
    const sampleRate = Number(
      upstreamUrl.searchParams.get("sample_rate") ?? "16000",
    );
    const channels = Number(
      upstreamUrl.searchParams.get("channels") ?? "1",
    );
    if (Number.isFinite(sampleRate) && sampleRate > 0) {
      return sampleRate * Math.max(1, channels) * 2;
    }
  }
  if (
    type === "audio/webm" ||
    type === "audio/ogg" ||
    type === "audio/flac"
  ) {
    return 16_000;
  }
  return ESTIMATE_BYTES_PER_SECOND_MP3;
}

export function estimateBatchBilledSeconds(
  contentLength: number,
  contentType: string | null,
  upstreamUrl: URL,
  limits: Limits,
): number {
  const channels = billedChannels(upstreamUrl);
  const bytesPerSecond = audioBytesPerSecondForEstimate(
    contentType,
    upstreamUrl,
  );
  const duration = Math.max(
    limits.stt.meterChunkSeconds,
    Math.ceil(contentLength / bytesPerSecond),
  );
  return duration * channels;
}

function chunkCharges(limits: Limits, seconds: number) {
  return {
    install: sttInstallRules(limits).map((rule) => ({ rule, amount: seconds })),
    global: sttGlobalRules(limits).map((rule) => ({ rule, amount: seconds })),
  };
}

function upstreamFailure(status: number, body: string): HttpError | Response {
  if (status === 401 || status === 402 || status === 403) {
    return new HttpError(
      502,
      "upstream_misconfigured",
      "Acorn's transcription service is misconfigured. Try again later.",
    );
  }
  if (status === 429) {
    return new HttpError(
      503,
      "upstream_busy",
      "Deepgram is busy right now. Try again in a moment.",
      {
        "retry-after": "10",
      },
    );
  }
  if (status >= 400 && status < 500) {
    return new Response(body.slice(0, 16_384), {
      status,
      headers: { "content-type": "application/json" },
    });
  }
  return new HttpError(
    502,
    "upstream_error",
    "Acorn's transcription service had a problem. Try again in a moment.",
  );
}

function sendableCloseCode(code: number | undefined): number {
  if (code === undefined || code === 1005 || code === 1006 || code === 1015) {
    return 1000;
  }
  return code === 1000 ||
    (code >= 1001 && code <= 1014) ||
    (code >= 3000 && code <= 4999)
    ? code
    : 1000;
}

function closeReason(reason: string): string {
  const bytes = new TextEncoder().encode(reason);
  if (bytes.length <= 123) {
    return reason;
  }
  return (
    new TextDecoder().decode(bytes.slice(0, 120)).replace(/\uFFFD+$/, "") + "…"
  );
}

export async function proxyLiveListen(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  installId: string,
  limits: Limits,
): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    throw new HttpError(
      426,
      "upgrade_required",
      "Live transcription needs a WebSocket connection.",
    );
  }
  const upstreamUrl = upstreamListenUrl(new URL(request.url), limits);
  const channels = billedChannels(upstreamUrl);
  const chunkSeconds = limits.stt.meterChunkSeconds * channels;
  const key = installKey(installId);

  const first = chunkCharges(limits, chunkSeconds);
  const opening = await reserve(
    env,
    key,
    [{ rule: sttConnectionRule(limits), amount: 1 }, ...first.install],
    first.global,
  );
  const reservations: Reservation[] = [opening];

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(upstreamUrl, {
      headers: {
        Upgrade: "websocket",
        Authorization: `Token ${env.DEEPGRAM_API_KEY}`,
      },
    });
  } catch {
    await refundReservedSeconds(env, opening);
    throw new HttpError(
      502,
      "upstream_unreachable",
      "Acorn couldn't reach Deepgram. Try again in a moment.",
    );
  }
  const upstream = upstreamResponse.webSocket;
  if (!upstream) {
    await refundReservedSeconds(env, opening);
    const failure = upstreamFailure(
      upstreamResponse.status,
      await upstreamResponse.text().catch(() => ""),
    );
    if (failure instanceof HttpError) {
      throw failure;
    }
    return failure;
  }

  upstream.accept();
  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();

  const openedAt = Date.now();
  let cutoffReason: string | null = null;
  let closed = false;
  let meterTimer: ReturnType<typeof setInterval> | undefined;
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const syncBilling = () =>
    reconcileLiveBilling(
      env,
      reservations,
      liveBilledSeconds(Date.now() - openedAt, channels),
    );

  const finish = (
    code: number | undefined,
    reason: string,
    origin: "client" | "upstream",
  ) => {
    if (closed) {
      return;
    }
    closed = true;
    if (meterTimer !== undefined) {
      clearInterval(meterTimer);
    }
    const outgoingCode = cutoffReason ? 1008 : sendableCloseCode(code);
    const outgoingReason = closeReason(cutoffReason ?? reason);
    try {
      if (origin === "upstream") {
        server.close(outgoingCode, outgoingReason);
      } else {
        upstream.close(sendableCloseCode(code), closeReason(reason));
      }
    } catch {
      // The other side may already be gone.
    }
    resolveDone();
  };

  const cutOff = (reason: string) => {
    if (cutoffReason || closed) {
      return;
    }
    cutoffReason = reason;
    try {
      upstream.send(CLOSE_STREAM);
    } catch {
      // Upstream already closed.
    }
    setTimeout(() => finish(1008, reason, "upstream"), 5_000);
  };

  const onMeterTick = async () => {
    if (closed) {
      return;
    }
    try {
      await syncBilling();
      if (closed) {
        return;
      }
      const next = chunkCharges(limits, chunkSeconds);
      const reservation = await reserve(env, key, next.install, next.global);
      if (closed) {
        await refundReservedSeconds(env, reservation);
        return;
      }
      reservations.push(reservation);
    } catch (error: unknown) {
      cutOff(
        error instanceof HttpError
          ? error.message
          : "Transcription limit reached.",
      );
    }
  };

  meterTimer = setInterval(() => {
    void onMeterTick();
  }, limits.stt.meterChunkSeconds * 1000);

  server.onmessage = (event) => {
    try {
      upstream.send(event.data);
    } catch {
      finish(1011, "Deepgram connection closed", "client");
    }
  };
  upstream.onmessage = (event) => {
    try {
      server.send(event.data);
    } catch {
      finish(1000, "client gone", "upstream");
    }
  };
  server.onclose = (event) =>
    finish(event.code, event.reason, "client");
  upstream.onclose = (event) =>
    finish(event.code, event.reason, "upstream");
  server.onerror = () => finish(1011, "client error", "client");
  upstream.onerror = () => finish(1011, "Deepgram error", "upstream");

  ctx.waitUntil(done.then(() => syncBilling()));

  return new Response(null, { status: 101, webSocket: client });
}

export async function proxyBatchListen(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  installId: string,
  limits: Limits,
): Promise<Response> {
  const contentLength = Number(request.headers.get("content-length") ?? "NaN");
  if (!Number.isFinite(contentLength) || contentLength <= 0) {
    throw new HttpError(
      411,
      "length_required",
      "Audio uploads need a Content-Length header.",
    );
  }
  if (contentLength > limits.stt.maxUploadBytes) {
    throw new HttpError(
      413,
      "audio_too_large",
      "This recording is too large for Acorn's included transcription.",
    );
  }
  if (!request.body) {
    throw new HttpError(400, "invalid_request", "The upload has no audio.");
  }

  const upstreamUrl = upstreamListenUrl(new URL(request.url), limits);
  const contentType = request.headers.get("content-type");
  const estimate = estimateBatchBilledSeconds(
    contentLength,
    contentType,
    upstreamUrl,
    limits,
  );
  const precheck = chunkCharges(limits, estimate);
  const reservation = await reserve(
    env,
    installKey(installId),
    [{ rule: sttConnectionRule(limits), amount: 1 }, ...precheck.install],
    precheck.global,
  );

  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, {
      method: "POST",
      headers: {
        Authorization: `Token ${env.DEEPGRAM_API_KEY}`,
        Accept: "application/json",
        "Content-Type": contentType ?? "application/octet-stream",
        "Content-Length": String(contentLength),
      },
      body: request.body,
    });
  } catch {
    await settle(env, reservation, "seconds", 0);
    throw new HttpError(
      502,
      "upstream_unreachable",
      "Acorn couldn't reach Deepgram. Try again in a moment.",
    );
  }

  const text = await upstream.text();
  if (!upstream.ok) {
    await settle(env, reservation, "seconds", 0);
    const failure = upstreamFailure(upstream.status, text);
    if (failure instanceof HttpError) {
      throw failure;
    }
    return failure;
  }

  const channels = billedChannels(upstreamUrl);
  let duration = 0;
  try {
    const metadata = (
      JSON.parse(text) as {
        metadata?: { duration?: number; channels?: number };
      }
    ).metadata;
    duration =
      (metadata?.duration ?? 0) *
      (channels > 1 ? (metadata?.channels ?? channels) : 1);
  } catch {
    duration = estimate;
  }
  ctx.waitUntil(settle(env, reservation, "seconds", Math.ceil(duration)));
  return new Response(text, {
    status: upstream.status,
    headers: { "content-type": "application/json" },
  });
}