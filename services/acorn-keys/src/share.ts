import { sha256Hex } from "./auth";
import type { Limits } from "./config";
import { shareInviteEmail, sendEmail, shareVerifyEmail } from "./email";
import { HttpError } from "./errors";
import type { LimitCharge } from "./limits";
import { installKey, reserve, settle } from "./meter";

const QUALIFYING_INSTALLS = 2;
const SHARE_CODE_LEN = 24;
const VERIFY_TTL_MS = 15 * 60 * 1000;
const VERIFY_COOLDOWN_MS = 45 * 1000;
const VERIFY_MAX_ATTEMPTS = 5;
const INVITE_SEND_MAX = 5;
export const SHARE_INVITEE_DAYS = 30;
export const SHARE_REFERRER_DAYS = 90;

const PERSONAL_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "ymail.com",
  "outlook.com",
  "outlook.co.uk",
  "hotmail.com",
  "hotmail.co.uk",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "hey.com",
  "fastmail.com",
]);

export type ShareRedeemResult = {
  status: string;
  qualified_count: number;
  granted_referrer: boolean;
};

type ShareRow = {
  code: string;
  referrer_mailbox_hash: string;
  owner_install_id: string | null;
  granted_at: number | null;
};

type VerificationRow = {
  code: string;
  mailbox_hash: string;
  otp_hash: string;
  expires_at: number;
  sent_at: number;
  attempts: number;
};

export function normalizeShareCode(code: unknown): string | null {
  if (typeof code !== "string") {
    return null;
  }
  const normalized = code.replace(/[^0-9a-fA-F]/g, "").toLowerCase();
  return normalized.length === SHARE_CODE_LEN ? normalized : null;
}

export function formatShareCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, "$1-");
}

export function normalizeMailbox(email: unknown): string | null {
  if (typeof email !== "string") {
    return null;
  }
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.indexOf("@");
  if (at === -1) {
    return null;
  }
  const local = trimmed.slice(0, at).split("+")[0];
  const domain = trimmed.slice(at + 1);
  if (
    !local ||
    !domain.includes(".") ||
    domain.includes("@") ||
    /\s/.test(trimmed)
  ) {
    return null;
  }
  return `${local}@${domain}`;
}

export function isBusinessMailbox(mailbox: string): boolean {
  return !PERSONAL_EMAIL_DOMAINS.has(mailbox.slice(mailbox.indexOf("@") + 1));
}

function reject(status: string): ShareRedeemResult {
  return { status, qualified_count: 0, granted_referrer: false };
}

async function otpHash(
  env: Env,
  otp: string,
  mailbox: string,
  code: string,
): Promise<string> {
  return sha256Hex(
    `${env.INSTALL_TOKEN_SECRET}:share-otp:${otp}:${mailbox}:${code}`,
  );
}

function randomOtp(): string {
  const value = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return value.toString().padStart(6, "0");
}

function emailCharges(
  limits: Limits,
  count: number,
): { install: LimitCharge[]; global: LimitCharge[] } {
  return {
    install: [
      {
        rule: {
          name: "email:day",
          window: "day",
          limit: limits.email.perInstallDaily,
          unit: "emails",
        },
        amount: count,
      },
    ],
    global: [
      {
        rule: {
          name: "email:day",
          window: "day",
          limit: limits.email.globalDaily,
          unit: "emails",
        },
        amount: count,
      },
    ],
  };
}

async function findShare(env: Env, code: string): Promise<ShareRow | null> {
  return env.DB.prepare(
    "SELECT code, referrer_mailbox_hash, owner_install_id, granted_at FROM shares WHERE code = ?",
  )
    .bind(code)
    .first<ShareRow>();
}

async function redeemCount(env: Env, code: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM share_redeems WHERE code = ?",
  )
    .bind(code)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

async function preflight(
  env: Env,
  code: string,
  referredHash: string,
): Promise<ShareRedeemResult | null> {
  const existing = await env.DB.prepare(
    "SELECT code FROM share_redeems WHERE referred_mailbox_hash = ?",
  )
    .bind(referredHash)
    .first<{ code: string }>();
  if (existing) {
    if (existing.code !== code) {
      return reject("duplicate");
    }
    const share = await findShare(env, code);
    return {
      status: "ok",
      qualified_count: Math.min(
        await redeemCount(env, code),
        QUALIFYING_INSTALLS,
      ),
      granted_referrer: share?.granted_at != null,
    };
  }

  const share = await findShare(env, code);
  if (!share) {
    return reject("missing");
  }
  if (share.referrer_mailbox_hash === referredHash) {
    return {
      status: "self",
      qualified_count: Math.min(
        await redeemCount(env, code),
        QUALIFYING_INSTALLS,
      ),
      granted_referrer: false,
    };
  }
  if ((await redeemCount(env, code)) >= QUALIFYING_INSTALLS) {
    return {
      status: "full",
      qualified_count: QUALIFYING_INSTALLS,
      granted_referrer: share.granted_at != null,
    };
  }
  return null;
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

export async function registerShare(
  request: Request,
  env: Env,
  installId: string,
): Promise<{ status: "ok" }> {
  const body = await readBody(request);
  const code = normalizeShareCode(body.code);
  if (!code) {
    throw new HttpError(400, "invalid_code", "That share code isn’t valid.");
  }
  const mailbox = normalizeMailbox(body.referrer_email);
  if (!mailbox) {
    throw new HttpError(
      400,
      "invalid_email",
      "Enter a valid email so we can send invites.",
    );
  }
  const referrerHash = await sha256Hex(mailbox);

  await env.DB.prepare(
    `INSERT INTO shares (code, referrer_mailbox_hash, owner_install_id, created_at)
     VALUES (?, ?, ?, ?) ON CONFLICT(code) DO NOTHING`,
  )
    .bind(code, referrerHash, installId, Date.now())
    .run();

  const share = await findShare(env, code);
  if (!share || share.referrer_mailbox_hash !== referrerHash) {
    throw new HttpError(
      409,
      "code_in_use",
      "That share code is already in use.",
    );
  }
  // Same referrer email on a new install (reinstall, lost token): move the code to it.
  if (share.owner_install_id !== installId) {
    await env.DB.prepare(
      "UPDATE shares SET owner_install_id = ? WHERE code = ?",
    )
      .bind(installId, code)
      .run();
  }
  return { status: "ok" };
}

export async function sendShareInvites(
  request: Request,
  env: Env,
  installId: string,
  limits: Limits,
): Promise<{ sent: string[]; failed: string[] }> {
  const body = await readBody(request);
  const code = normalizeShareCode(body.code);
  if (!code) {
    throw new HttpError(400, "invalid_code", "That share code isn’t valid.");
  }
  const share = await findShare(env, code);
  if (!share || share.owner_install_id !== installId) {
    throw new HttpError(
      403,
      "not_share_owner",
      "Set up your share code on this computer before sending invites.",
    );
  }

  const recipients: string[] = [];
  for (const value of Array.isArray(body.recipient_emails)
    ? body.recipient_emails
    : []) {
    const mailbox = normalizeMailbox(value);
    if (mailbox && !recipients.includes(mailbox)) {
      recipients.push(mailbox);
    }
    if (recipients.length === INVITE_SEND_MAX) {
      break;
    }
  }
  if (recipients.length === 0) {
    throw new HttpError(
      400,
      "no_recipients",
      "Enter at least one email to invite.",
    );
  }

  const charges = emailCharges(limits, recipients.length);
  const reservation = await reserve(
    env,
    installKey(installId),
    charges.install,
    charges.global,
  );

  const formatted = formatShareCode(code);
  const results = await Promise.all(
    recipients.map(async (mailbox) => ({
      mailbox,
      ok: await sendEmail(
        env,
        shareInviteEmail(mailbox, formatted, env.SHARE_DOWNLOAD_URL),
      ),
    })),
  );
  const sent = results
    .filter((result) => result.ok)
    .map((result) => result.mailbox);
  const failed = results
    .filter((result) => !result.ok)
    .map((result) => result.mailbox);
  await settle(env, reservation, "emails", sent.length);

  if (sent.length === 0) {
    throw new HttpError(
      502,
      "email_failed",
      "Couldn’t send those invites. Share the code instead.",
    );
  }
  return { sent, failed };
}

async function readRedeemInput(
  request: Request,
): Promise<
  | { code: string; mailbox: string; body: Record<string, unknown> }
  | ShareRedeemResult
> {
  const body = await readBody(request);
  const code = normalizeShareCode(body.code);
  if (!code) {
    throw new HttpError(400, "invalid_code", "That share code isn’t valid.");
  }
  const mailbox = normalizeMailbox(body.referred_email);
  if (!mailbox) {
    return reject("invalid");
  }
  if (!isBusinessMailbox(mailbox)) {
    return reject("personal");
  }
  return { code, mailbox, body };
}

export async function requestShareVerify(
  request: Request,
  env: Env,
  installId: string,
  limits: Limits,
): Promise<ShareRedeemResult> {
  const input = await readRedeemInput(request);
  if ("status" in input) {
    return input;
  }
  const { code, mailbox } = input;
  const referredHash = await sha256Hex(mailbox);

  const blocked = await preflight(env, code, referredHash);
  if (blocked) {
    return blocked;
  }

  const now = Date.now();
  const pending = await env.DB.prepare(
    "SELECT code, mailbox_hash, otp_hash, expires_at, sent_at, attempts FROM share_verifications WHERE install_id = ?",
  )
    .bind(installId)
    .first<VerificationRow>();
  if (
    pending &&
    pending.code === code &&
    pending.mailbox_hash === referredHash &&
    now - pending.sent_at < VERIFY_COOLDOWN_MS
  ) {
    return reject("cooldown");
  }

  const charges = emailCharges(limits, 1);
  const reservation = await reserve(
    env,
    installKey(installId),
    charges.install,
    charges.global,
  );
  const otp = randomOtp();
  if (!(await sendEmail(env, shareVerifyEmail(mailbox, otp)))) {
    await settle(env, reservation, "emails", 0);
    throw new HttpError(
      502,
      "email_failed",
      "Could not send the confirmation email. Try again in a minute.",
    );
  }

  await env.DB.prepare(
    `INSERT INTO share_verifications (install_id, code, mailbox_hash, otp_hash, expires_at, sent_at, attempts)
     VALUES (?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(install_id) DO UPDATE SET
       code = excluded.code, mailbox_hash = excluded.mailbox_hash, otp_hash = excluded.otp_hash,
       expires_at = excluded.expires_at, sent_at = excluded.sent_at, attempts = 0`,
  )
    .bind(
      installId,
      code,
      referredHash,
      await otpHash(env, otp, mailbox, code),
      now + VERIFY_TTL_MS,
      now,
    )
    .run();

  return { status: "sent", qualified_count: 0, granted_referrer: false };
}

export async function confirmShareVerify(
  request: Request,
  env: Env,
  installId: string,
): Promise<ShareRedeemResult> {
  const input = await readRedeemInput(request);
  if ("status" in input) {
    return input;
  }
  const { code, mailbox, body } = input;
  const digits =
    typeof body.otp === "string" ? body.otp.replace(/\D/g, "") : "";
  if (digits.length !== 6) {
    return reject("invalid");
  }
  const referredHash = await sha256Hex(mailbox);
  const now = Date.now();

  const pending = await env.DB.prepare(
    "SELECT code, mailbox_hash, otp_hash, expires_at, sent_at, attempts FROM share_verifications WHERE install_id = ?",
  )
    .bind(installId)
    .first<VerificationRow>();
  const clear = env.DB.prepare(
    "DELETE FROM share_verifications WHERE install_id = ?",
  ).bind(installId);
  if (
    !pending ||
    pending.code !== code ||
    pending.mailbox_hash !== referredHash
  ) {
    return reject("expired");
  }
  if (pending.expires_at <= now || pending.attempts >= VERIFY_MAX_ATTEMPTS) {
    await clear.run();
    return reject("expired");
  }

  // Count the attempt before comparing so parallel guesses can't share one slot.
  const attempt = await env.DB.prepare(
    "UPDATE share_verifications SET attempts = attempts + 1 WHERE install_id = ? AND attempts < ? RETURNING attempts",
  )
    .bind(installId, VERIFY_MAX_ATTEMPTS)
    .first<{ attempts: number }>();
  if (!attempt) {
    await clear.run();
    return reject("expired");
  }
  if (pending.otp_hash !== (await otpHash(env, digits, mailbox, code))) {
    return reject(
      attempt.attempts >= VERIFY_MAX_ATTEMPTS ? "expired" : "mismatch",
    );
  }

  await clear.run();
  return redeemShare(env, code, referredHash, installId);
}

export async function redeemShare(
  env: Env,
  code: string,
  referredHash: string,
  installId: string,
): Promise<ShareRedeemResult> {
  const blocked = await preflight(env, code, referredHash);
  if (blocked) {
    return blocked;
  }

  const now = Date.now();
  // One statement, so D1 applies the count check and the insert atomically.
  const inserted = await env.DB.prepare(
    `INSERT INTO share_redeems (referred_mailbox_hash, code, install_id, redeemed_at)
     SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM share_redeems WHERE code = ?) < ?
     ON CONFLICT(referred_mailbox_hash) DO NOTHING`,
  )
    .bind(referredHash, code, installId, now, code, QUALIFYING_INSTALLS)
    .run();
  if (inserted.meta.changes !== 1) {
    return (await preflight(env, code, referredHash)) ?? reject("full");
  }

  await env.LIMITER.getByName(installKey(installId)).grantPro(
    SHARE_INVITEE_DAYS,
  );

  const count = await redeemCount(env, code);
  let grantedReferrer = false;
  if (count >= QUALIFYING_INSTALLS) {
    const granted = await env.DB.prepare(
      "UPDATE shares SET granted_at = ? WHERE code = ? AND granted_at IS NULL RETURNING owner_install_id",
    )
      .bind(now, code)
      .first<{ owner_install_id: string | null }>();
    if (granted?.owner_install_id) {
      await env.LIMITER.getByName(
        installKey(granted.owner_install_id),
      ).grantPro(SHARE_REFERRER_DAYS);
    }
    grantedReferrer = true;
  }

  return {
    status: "ok",
    qualified_count: Math.min(count, QUALIFYING_INSTALLS),
    granted_referrer: grantedReferrer,
  };
}

export async function shareStatus(
  url: URL,
  env: Env,
): Promise<{ code: string; qualified_count: number; granted: boolean }> {
  const code = normalizeShareCode(url.searchParams.get("code"));
  if (!code) {
    throw new HttpError(400, "invalid_code", "That share code isn’t valid.");
  }
  const share = await findShare(env, code);
  return {
    code,
    qualified_count: share
      ? Math.min(await redeemCount(env, code), QUALIFYING_INSTALLS)
      : 0,
    granted: share?.granted_at != null,
  };
}
