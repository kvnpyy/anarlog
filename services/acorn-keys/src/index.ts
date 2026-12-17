import { authenticate } from "./auth";
import { resolveLimits } from "./config";
import { errorResponse, HttpError } from "./errors";
import { exchangeGoogleToken } from "./google";
import { describeInstall, registerInstall } from "./installs";
import { redeemInvite } from "./invites";
import { proxyAnthropicMessages } from "./llm";
import {
  confirmShareVerify,
  registerShare,
  requestShareVerify,
  sendShareInvites,
  shareStatus,
} from "./share";
import { proxyBatchListen, proxyLiveListen } from "./stt";
import {
  decoyForbiddenResponse,
  isDecoyPath,
  runDailyDigest,
  scheduleHoneypotLog,
} from "./honeypot";
import {
  getTelemetrySummary,
  postTelemetryEvents,
  postTelemetryHeartbeat,
} from "./telemetry";

export { UsageLimiter } from "./limiter";

const LLM_PATH = "/v1/llm/anthropic/v1/messages";

function anthropicErrorType(status: number): string {
  switch (status) {
    case 400:
    case 413:
      return "invalid_request_error";
    case 401:
      return "authentication_error";
    case 402:
    case 403:
      return "permission_error";
    case 429:
      return "rate_limit_error";
    case 503:
      return "overloaded_error";
    default:
      return "api_error";
  }
}

/** Anthropic-shaped errors, so the app's AI SDK surfaces our message as-is. */
function anthropicErrorResponse(error: HttpError): Response {
  return Response.json(
    {
      type: "error",
      error: { type: anthropicErrorType(error.status), message: error.message },
      acorn_code: error.code,
    },
    { status: error.status, headers: error.headers },
  );
}

function methodNotAllowed(): never {
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}

async function route(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response> {
  const limits = resolveLimits(env.LIMITS);
  const { pathname } = url;

  if (isDecoyPath(pathname)) {
    scheduleHoneypotLog(request, env, ctx);
    return decoyForbiddenResponse();
  }

  if (pathname === "/healthz") {
    return new Response("ok");
  }
  if (pathname === "/v1/installs") {
    if (request.method !== "POST") methodNotAllowed();
    return registerInstall(request, env, limits);
  }
  if (pathname === "/v1/telemetry/summary") {
    if (request.method !== "GET") methodNotAllowed();
    return getTelemetrySummary(request, env);
  }

  const installId = await authenticate(request, env);

  switch (pathname) {
    case "/v1/me":
      return describeInstall(env, installId, limits);
    case LLM_PATH:
      if (request.method !== "POST") methodNotAllowed();
      return proxyAnthropicMessages(request, env, ctx, installId, limits);
    case "/v1/stt/deepgram/listen":
      if (request.method === "GET")
        return proxyLiveListen(request, env, ctx, installId, limits);
      if (request.method === "POST")
        return proxyBatchListen(request, env, ctx, installId, limits);
      return methodNotAllowed();
    case "/v1/pro/invites/redeem":
      if (request.method !== "POST") methodNotAllowed();
      return Response.json(await redeemInvite(request, env, installId, limits));
    case "/v1/share/register":
      if (request.method !== "POST") methodNotAllowed();
      return Response.json(await registerShare(request, env, installId));
    case "/v1/share/invites":
      if (request.method !== "POST") methodNotAllowed();
      return Response.json(
        await sendShareInvites(request, env, installId, limits),
      );
    case "/v1/share/verify/request":
      if (request.method !== "POST") methodNotAllowed();
      return Response.json(
        await requestShareVerify(request, env, installId, limits),
      );
    case "/v1/share/verify/confirm":
      if (request.method !== "POST") methodNotAllowed();
      return Response.json(await confirmShareVerify(request, env, installId));
    case "/v1/share/status":
      return Response.json(await shareStatus(url, env));
    case "/v1/google/token":
      if (request.method !== "POST") methodNotAllowed();
      return exchangeGoogleToken(request, env, installId, limits);
    case "/v1/telemetry/heartbeat":
      if (request.method !== "POST") methodNotAllowed();
      return postTelemetryHeartbeat(request, env, installId);
    case "/v1/telemetry/events":
      if (request.method !== "POST") methodNotAllowed();
      return postTelemetryEvents(request, env, installId);
    default:
      throw new HttpError(404, "not_found", "Not found.");
  }
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    try {
      return await route(request, env, ctx, url);
    } catch (error) {
      if (error instanceof HttpError) {
        if (error.status >= 500) {
          console.warn(
            JSON.stringify({
              message: "request_failed",
              path: url.pathname,
              code: error.code,
            }),
          );
        }
        return url.pathname === LLM_PATH
          ? anthropicErrorResponse(error)
          : errorResponse(error);
      }
      console.error(
        JSON.stringify({
          message: "unhandled_error",
          path: url.pathname,
          error: String(error),
        }),
      );
      const internal = new HttpError(
        500,
        "internal_error",
        "Acorn's key server hit an error. Try again in a moment.",
      );
      return url.pathname === LLM_PATH
        ? anthropicErrorResponse(internal)
        : errorResponse(internal);
    }
  },
  async scheduled(_event, env, ctx): Promise<void> {
    ctx.waitUntil(runDailyDigest(env).catch(() => {}));
  },
} satisfies ExportedHandler<Env>;
