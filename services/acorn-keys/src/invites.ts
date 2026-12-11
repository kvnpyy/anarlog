import type { Limits } from "./config";
import { HttpError } from "./errors";
import { installKey, reserve } from "./meter";

const INVITE_HASH = /^[a-f0-9]{64}$/;

type InviteRow = {
  hash: string;
  redeemed_at: number | null;
  redeemed_install_id: string | null;
};

export type InviteRedeemStatus = "ok" | "used" | "invalid";

/**
 * Codes redeemed by builds that still wrote to the old GitHub ledger. Checked
 * until the old deploy key is revoked and the ledger is imported into D1;
 * then `LEGACY_INVITE_LEDGER_URL` should be removed.
 */
async function legacyLedgerHas(env: Env, hash: string): Promise<boolean> {
  const url = env.LEGACY_INVITE_LEDGER_URL?.trim();
  if (!url) {
    return false;
  }
  let response: Response;
  try {
    response = await fetch(url, {
      cf: { cacheTtl: 30, cacheEverything: true },
    });
  } catch {
    throw new HttpError(
      503,
      "ledger_unreachable",
      "Acorn couldn't check this invite right now. Try again in a minute.",
    );
  }
  if (response.status === 404) {
    return false;
  }
  if (!response.ok) {
    throw new HttpError(
      503,
      "ledger_unreachable",
      "Acorn couldn't check this invite right now. Try again in a minute.",
    );
  }
  const ledger = (await response.json().catch(() => null)) as {
    redeemed?: unknown;
  } | null;
  return (
    Array.isArray(ledger?.redeemed) &&
    ledger.redeemed.some(
      (entry) => typeof entry === "string" && entry.toLowerCase() === hash,
    )
  );
}

export async function redeemInvite(
  request: Request,
  env: Env,
  installId: string,
  limits: Limits,
): Promise<{ status: InviteRedeemStatus }> {
  const body = await request
    .json<{ hash?: unknown }>()
    .catch(() => ({}) as { hash?: unknown });
  const hash =
    typeof body.hash === "string" ? body.hash.trim().toLowerCase() : "";
  if (!INVITE_HASH.test(hash)) {
    return { status: "invalid" };
  }

  await reserve(env, installKey(installId), [
    {
      rule: {
        name: "invites:attempts:hour",
        window: "hour",
        limit: limits.invites.attemptsPerHour,
        unit: "attempts",
      },
      amount: 1,
    },
  ]);

  const select = env.DB.prepare(
    "SELECT hash, redeemed_at, redeemed_install_id FROM invite_codes WHERE hash = ?",
  ).bind(hash);
  const row = await select.first<InviteRow>();
  if (!row) {
    return { status: "invalid" };
  }
  if (row.redeemed_at !== null) {
    return {
      status:
        row.redeemed_install_id === installId
          ? await grant(env, installId)
          : "used",
    };
  }

  const now = Date.now();
  if (await legacyLedgerHas(env, hash)) {
    await env.DB.prepare(
      "UPDATE invite_codes SET redeemed_at = ?, redeemed_install_id = 'legacy-ledger' WHERE hash = ? AND redeemed_at IS NULL",
    )
      .bind(now, hash)
      .run();
    return { status: "used" };
  }

  // The conditional UPDATE is the single point of truth: SQLite applies it
  // atomically, so only one install can flip `redeemed_at` from NULL.
  const result = await env.DB.prepare(
    "UPDATE invite_codes SET redeemed_at = ?, redeemed_install_id = ? WHERE hash = ? AND redeemed_at IS NULL",
  )
    .bind(now, installId, hash)
    .run();
  if (result.meta.changes === 1) {
    return { status: await grant(env, installId) };
  }

  const after = await select.first<InviteRow>();
  return {
    status:
      after?.redeemed_install_id === installId
        ? await grant(env, installId)
        : "used",
  };
}

async function grant(env: Env, installId: string): Promise<"ok"> {
  await env.LIMITER.getByName(installKey(installId)).grantPro(null);
  return "ok";
}
