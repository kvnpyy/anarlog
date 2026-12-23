const DECOY_PATHS = new Set([
  "/api/v1/export_all_users",
  "/admin",
  "/api/admin/keys",
  "/.env",
  "/wp-admin",
  "/api/v1/keys/dump",
]);

export const HONEYPOT_DECOY_PATHS = [...DECOY_PATHS] as const;

/** Paths the desktop app and operators hit; used to guard decoy collisions in tests. */
export const REAL_KEYSERVER_PATHS = [
  "/healthz",
  "/v1/installs",
  "/v1/telemetry/summary",
  "/v1/me",
  "/v1/llm/anthropic/v1/messages",
  "/v1/stt/deepgram/listen",
  "/v1/pro/invites/redeem",
  "/v1/share/register",
  "/v1/share/invites",
  "/v1/share/verify/request",
  "/v1/share/verify/confirm",
  "/v1/share/status",
  "/v1/google/token",
  "/v1/telemetry/heartbeat",
  "/v1/telemetry/events",
] as const;

export const DIGEST_TARGETED_PATHS = [
  "/api/admin/keys",
  "/api/v1/keys/dump",
  "/api/v1/export_all_users",
] as const;

export const DIGEST_NOISE_PATHS = ["/.env", "/wp-admin", "/admin"] as const;

const RETENTION_SECONDS = 30 * 24 * 60 * 60;
const IMMEDIATE_THRESHOLD = 20;
const IMMEDIATE_WINDOW_SECONDS = 60 * 60;
const IMMEDIATE_ALERT_COOLDOWN_SECONDS = 60 * 60;
const IMMEDIATE_ALERT_META_KEY = "last_immediate_alert_ts";
const USER_AGENT_MAX = 256;
const DIGEST_TARGETED_IP_LIMIT = 10;

export function isDecoyPath(pathname: string): boolean {
  return DECOY_PATHS.has(pathname);
}

export function decoyForbiddenResponse(): Response {
  return Response.json(
    {
      error: {
        code: "forbidden",
        message: "You do not have permission to access this resource.",
      },
    },
    { status: 403 },
  );
}

function truncateUserAgent(value: string | null): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return "-";
  }
  return trimmed.length > USER_AGENT_MAX
    ? trimmed.slice(0, USER_AGENT_MAX)
    : trimmed;
}

function readClientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip")?.trim() || "unknown";
}

function readCf(request: Request): IncomingRequestCfProperties | undefined {
  return (request as Request<unknown, IncomingRequestCfProperties>).cf;
}

export function scheduleHoneypotLog(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): void {
  ctx.waitUntil(logHoneypotHit(request, env).catch(() => {}));
}

async function logHoneypotHit(request: Request, env: Env): Promise<void> {
  const url = new URL(request.url);
  const cf = readCf(request);
  const ts = Math.floor(Date.now() / 1000);
  const ip = readClientIp(request);

  await env.DB.prepare(
    `INSERT INTO honeypot_hits (ts, path, method, ip, country, asn, as_org, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      ts,
      url.pathname,
      request.method,
      ip,
      cf?.country ?? null,
      cf?.asn ?? null,
      cf?.asOrganization ?? null,
      truncateUserAgent(request.headers.get("user-agent")),
    )
    .run();

  await purgeOldHoneypotHits(env.DB, ts);

  const windowStart = ts - IMMEDIATE_WINDOW_SECONDS;
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS hits FROM honeypot_hits WHERE ip = ? AND ts >= ?`,
  )
    .bind(ip, windowStart)
    .first<{ hits: number }>();
  const hitCount = row?.hits ?? 0;
  if (hitCount !== IMMEDIATE_THRESHOLD) {
    return;
  }

  const lastAlert = await metaGet(env, IMMEDIATE_ALERT_META_KEY);
  const lastAlertTs = lastAlert ? Number.parseInt(lastAlert, 10) : 0;
  if (
    Number.isFinite(lastAlertTs) &&
    ts - lastAlertTs < IMMEDIATE_ALERT_COOLDOWN_SECONDS
  ) {
    return;
  }

  const country = cf?.country ?? "?";
  const sent = await sendTelegram(
    env,
    `Acorn key server honeypot: ${ip} (${country}) hit decoys ${hitCount}× in the last hour (path ${url.pathname}).`,
  );
  if (sent) {
    await metaSet(env, IMMEDIATE_ALERT_META_KEY, String(ts));
  }
}

async function metaGet(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT value FROM honeypot_meta WHERE key = ?`,
  )
    .bind(key)
    .first<{ value: string }>();
  return row?.value ?? null;
}

async function metaSet(env: Env, key: string, value: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO honeypot_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(key, value)
    .run();
}

async function sendTelegram(env: Env, text: string): Promise<boolean> {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) {
    return false;
  }
  const response = await fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    },
  );
  return response.ok;
}

export type HoneypotDigestStats = {
  targetedHitCount: number;
  noiseHitCount: number;
  hasTargetedPathHit: boolean;
  targetedPaths: { path: string; hits: number }[];
  targetedIps: { ip: string; country: string | null; path: string }[];
};

async function purgeOldHoneypotHits(
  db: D1Database,
  nowTs: number,
): Promise<void> {
  await db
    .prepare(`DELETE FROM honeypot_hits WHERE ts < ?`)
    .bind(nowTs - RETENTION_SECONDS)
    .run();
}

export async function loadDigestStats(
  db: D1Database,
  sinceTs: number,
): Promise<HoneypotDigestStats> {
  const targetedPlaceholders = DIGEST_TARGETED_PATHS.map(() => "?").join(", ");
  const noisePlaceholders = DIGEST_NOISE_PATHS.map(() => "?").join(", ");

  const targetedCount = await db
    .prepare(
      `SELECT COUNT(*) AS hits FROM honeypot_hits
       WHERE ts >= ? AND path IN (${targetedPlaceholders})`,
    )
    .bind(sinceTs, ...DIGEST_TARGETED_PATHS)
    .first<{ hits: number }>();

  const noiseCount = await db
    .prepare(
      `SELECT COUNT(*) AS hits FROM honeypot_hits
       WHERE ts >= ? AND path IN (${noisePlaceholders})`,
    )
    .bind(sinceTs, ...DIGEST_NOISE_PATHS)
    .first<{ hits: number }>();

  const targetedPathsResult = await db
    .prepare(
      `SELECT path, COUNT(*) AS hits
       FROM honeypot_hits
       WHERE ts >= ? AND path IN (${targetedPlaceholders})
       GROUP BY path
       ORDER BY hits DESC, path ASC`,
    )
    .bind(sinceTs, ...DIGEST_TARGETED_PATHS)
    .all<{ path: string; hits: number }>();

  const targetedHits = await db
    .prepare(
      `SELECT ip, country, path, ts
       FROM honeypot_hits
       WHERE ts >= ? AND path IN (${targetedPlaceholders})
       ORDER BY ts ASC`,
    )
    .bind(sinceTs, ...DIGEST_TARGETED_PATHS)
    .all<{ ip: string; country: string | null; path: string; ts: number }>();

  const targetedIps: HoneypotDigestStats["targetedIps"] = [];
  const seenIps = new Set<string>();
  for (const row of targetedHits.results ?? []) {
    if (seenIps.has(row.ip)) {
      continue;
    }
    seenIps.add(row.ip);
    targetedIps.push({
      ip: row.ip,
      country: row.country,
      path: row.path,
    });
    if (targetedIps.length >= DIGEST_TARGETED_IP_LIMIT) {
      break;
    }
  }

  const targetedHitCount = targetedCount?.hits ?? 0;

  return {
    targetedHitCount,
    noiseHitCount: noiseCount?.hits ?? 0,
    hasTargetedPathHit: targetedHitCount > 0,
    targetedPaths: targetedPathsResult.results ?? [],
    targetedIps,
  };
}

export function formatDailyDigest(stats: HoneypotDigestStats): string {
  const lines = [
    "Sent because: hit on a targeted decoy path.",
    `Acorn key server honeypot (24h): ${stats.targetedHitCount} targeted hit(s).`,
    "",
    "Targeted paths:",
  ];
  if (stats.targetedPaths.length === 0) {
    lines.push("  (none)");
  } else {
    for (const row of stats.targetedPaths) {
      lines.push(`  ${row.path}: ${row.hits}`);
    }
  }
  lines.push("", "First IPs on targeted paths:");
  if (stats.targetedIps.length === 0) {
    lines.push("  (none)");
  } else {
    for (const row of stats.targetedIps) {
      const country = row.country ?? "?";
      lines.push(`  ${row.ip} (${country}): ${row.path}`);
    }
  }
  lines.push(
    "",
    `Scanner noise (/.env, /wp-admin, /admin): ${stats.noiseHitCount} hit(s).`,
  );
  return lines.join("\n");
}

export async function deliverDailyDigest(
  env: Env,
  stats: HoneypotDigestStats,
): Promise<void> {
  if (!stats.hasTargetedPathHit) {
    return;
  }
  await sendTelegram(env, formatDailyDigest(stats));
}

export async function runDailyDigest(env: Env): Promise<void> {
  const nowTs = Math.floor(Date.now() / 1000);
  await purgeOldHoneypotHits(env.DB, nowTs);
  const sinceTs = nowTs - 24 * 60 * 60;
  const stats = await loadDigestStats(env.DB, sinceTs);
  await deliverDailyDigest(env, stats);
}
