import { HttpError } from "./errors";

const TOKEN_VERSION = "acn1";
const SIGNING_CONTEXT = "acorn-install-token:v1:";
const INSTALL_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

const encoder = new TextEncoder();

export function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  try {
    const padded = value
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(value.length / 4) * 4, "=");
    return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

async function signingKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export function newInstallId(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(16)));
}

export async function mintInstallToken(
  secret: string,
  installId: string,
): Promise<string> {
  const key = await signingKey(secret);
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(SIGNING_CONTEXT + installId),
    ),
  );
  return `${TOKEN_VERSION}.${installId}.${base64Url(signature)}`;
}

/** Returns the install id when the token was signed with `secret`. Uses HMAC verify, which compares in constant time. */
export async function verifyInstallToken(
  secret: string,
  token: string,
): Promise<string | null> {
  const [version, installId, signature, ...rest] = token.split(".");
  if (
    rest.length > 0 ||
    version !== TOKEN_VERSION ||
    !installId ||
    !signature
  ) {
    return null;
  }
  if (!INSTALL_ID_PATTERN.test(installId)) {
    return null;
  }
  const signatureBytes = fromBase64Url(signature);
  if (!signatureBytes) {
    return null;
  }
  const key = await signingKey(secret);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    signatureBytes,
    encoder.encode(SIGNING_CONTEXT + installId),
  );
  return valid ? installId : null;
}

/** Accepts `Bearer <token>` and Deepgram-style `Token <token>`. */
export function readCredential(request: Request): string | null {
  const header = request.headers.get("authorization")?.trim();
  if (!header) {
    return null;
  }
  const match = /^(?:Bearer|Token)\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : null;
}

export async function authenticate(
  request: Request,
  env: Env,
): Promise<string> {
  const token = readCredential(request);
  if (!token) {
    throw new HttpError(
      401,
      "missing_token",
      "This request needs an Acorn install token.",
    );
  }
  const installId = await verifyInstallToken(env.INSTALL_TOKEN_SECRET, token);
  if (!installId) {
    throw new HttpError(
      401,
      "invalid_token",
      "This Acorn install token isn't valid. Acorn will set up a new one.",
    );
  }
  if (await env.REVOKED.get(installId)) {
    throw new HttpError(
      403,
      "revoked",
      "This Acorn install was blocked for abuse. Contact support@useacorn.app.",
    );
  }
  return installId;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * IPv6 clients usually control a whole /64, so registrations are limited per
 * /64 rather than per address. The hash is keyed with the token secret so
 * stored values can't be reversed into addresses by brute force.
 */
export async function clientNetworkKey(
  request: Request,
  secret: string,
): Promise<string> {
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const network = ip.includes(":") ? ipv6Prefix64(ip) : ip;
  return (await sha256Hex(`${secret}:${network}`)).slice(0, 32);
}

export function ipv6Prefix64(ip: string): string {
  const [head, tail] = ip.toLowerCase().split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = tail ? tail.split(":") : [];
  const parts =
    tail === undefined
      ? headParts
      : [
          ...headParts,
          ...Array(Math.max(0, 8 - headParts.length - tailParts.length)).fill(
            "0",
          ),
          ...tailParts,
        ];
  return `${parts
    .slice(0, 4)
    .map((part) => (parseInt(part, 16) || 0).toString(16))
    .join(":")}::/64`;
}
