import type { Limits } from "./config";
import { HttpError } from "./errors";
import { installKey, reserve } from "./meter";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const LOOPBACK_REDIRECT =
  /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}\/auth\/callback$/;
const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

/**
 * Google's "Desktop app" OAuth clients still require `client_secret` on the
 * token endpoint even with PKCE, so the secret stays here and the app sends
 * only the PKCE code or its refresh token. Tokens pass through; nothing is
 * stored or logged.
 */
export function googleTokenForm(
  body: Record<string, unknown>,
  clientId: string,
  clientSecret: string,
): URLSearchParams {
  const grantType = body.grant_type;
  const form = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
  });

  if (grantType === "authorization_code") {
    const { code, code_verifier: verifier, redirect_uri: redirectUri } = body;
    if (typeof code !== "string" || !code || code.length > 2048) {
      throw new HttpError(
        400,
        "invalid_request",
        "Google sign-in is missing its code.",
      );
    }
    if (typeof verifier !== "string" || !PKCE_VERIFIER.test(verifier)) {
      throw new HttpError(400, "invalid_request", "Google sign-in needs PKCE.");
    }
    if (
      typeof redirectUri !== "string" ||
      !LOOPBACK_REDIRECT.test(redirectUri)
    ) {
      throw new HttpError(
        400,
        "invalid_request",
        "Google sign-in must redirect back to Acorn on this computer.",
      );
    }
    form.set("grant_type", "authorization_code");
    form.set("code", code);
    form.set("code_verifier", verifier);
    form.set("redirect_uri", redirectUri);
    return form;
  }

  if (grantType === "refresh_token") {
    const refreshToken = body.refresh_token;
    if (
      typeof refreshToken !== "string" ||
      !refreshToken ||
      refreshToken.length > 2048
    ) {
      throw new HttpError(
        400,
        "invalid_request",
        "Google Calendar needs to be reconnected.",
      );
    }
    form.set("grant_type", "refresh_token");
    form.set("refresh_token", refreshToken);
    return form;
  }

  throw new HttpError(400, "invalid_request", "Unsupported Google grant type.");
}

export async function exchangeGoogleToken(
  request: Request,
  env: Env,
  installId: string,
  limits: Limits,
): Promise<Response> {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(
      400,
      "invalid_request",
      "The request body must be a JSON object.",
    );
  }
  const form = googleTokenForm(
    body as Record<string, unknown>,
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_CLIENT_SECRET,
  );

  await reserve(env, installKey(installId), [
    {
      rule: {
        name: "google:requests:hour",
        window: "hour",
        limit: limits.google.requestsPerHour,
        unit: "requests",
      },
      amount: 1,
    },
  ]);

  let upstream: Response;
  try {
    upstream = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
    });
  } catch {
    throw new HttpError(
      502,
      "upstream_unreachable",
      "Acorn couldn't reach Google. Try again in a moment.",
    );
  }
  return new Response((await upstream.text()).slice(0, 65_536), {
    status: upstream.status,
    headers: {
      "content-type":
        upstream.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
    },
  });
}
