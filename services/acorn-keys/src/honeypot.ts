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

export const DIGEST_MIN_TOTAL_HITS = 25;
export const DIGEST_MIN_DISTINCT_IPS = 5;

const RETENTION_SECONDS = 30 * 24 * 60 * 60;
const IMMEDIATE_THRESHOLD = 20;
const IMMEDIATE_WINDOW_SECONDS = 60 * 60;
const IMMEDIATE_ALERT_COOLDOWN_SECONDS = 60 * 60;
const IMMEDIATE_ALERT_META_KEY = "last_immediate_alert_ts";
const USER_AGENT_MAX = 256;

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

export type DigestSendReason = "targeted_path" | "volume" | "distinct_ips";

export type HoneypotDigestStats = {
  totalHits: number;
  distinctIpCount: number;
  hasTargetedPathHit: boolean;
  topIps: { ip: string; country: string | null; hits: number }[];
  topPaths: { path: string; hits: number }[];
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

export function digestSendReasons(
  stats: HoneypotDigestStats,
): DigestSendReason[] {
  if (stats.totalHits === 0) {
    return [];
  }
  const reasons: DigestSendReason[] = [];
  if (stats.hasTargetedPathHit) {
    reasons.push("targeted_path");
  }
  if (stats.totalHits >= DIGEST_MIN_TOTAL_HITS) {
    reasons.push("volume");
  }
  if (stats.distinctIpCount >= DIGEST_MIN_DISTINCT_IPS) {
    reasons.push("distinct_ips");
  }
  return reasons;
}

export async function loadDigestStats(
  db: D1Database,
  sinceTs: number,
): Promise<HoneypotDigestStats> {
  const total = await db
    .prepare(`SELECT COUNT(*) AS hits FROM honeypot_hits WHERE ts >= ?`)
    .bind(sinceTs)
    .first<{ hits: number }>();

  const distinctIps = await db
    .prepare(
      `SELECT COUNT(DISTINCT ip) AS ips FROM honeypot_hits WHERE ts >= ?`,
    )
    .bind(sinceTs)
    .first<{ ips: number }>();

  const targetedPlaceholders = DIGEST_TARGETED_PATHS.map(() => "?").join(", ");
  const targeted = await db
    .prepare(
      `SELECT COUNT(*) AS hits FROM honeypot_hits
       WHERE ts >= ? AND path IN (${targetedPlaceholders})`,
    )
    .bind(sinceTs, ...DIGEST_TARGETED_PATHS)
    .first<{ hits: number }>();

  const topIpsResult = await db
    .prepare(
      `SELECT ip, MAX(country) AS country, COUNT(*) AS hits
       FROM honeypot_hits
       WHERE ts >= ?
       GROUP BY ip
       ORDER BY hits DESC
       LIMIT 5`,
    )
    .bind(sinceTs)
    .all<{ ip: string; country: string | null; hits: number }>();

  const topPathsResult = await db
    .prepare(
      `SELECT path, COUNT(*) AS hits
       FROM honeypot_hits
       WHERE ts >= ?
       GROUP BY path
       ORDER BY hits DESC
       LIMIT 5`,
    )
    .bind(sinceTs)
    .all<{ path: string; hits: number }>();

  return {
    totalHits: total?.hits ?? 0,
    distinctIpCount: distinctIps?.ips ?? 0,
    hasTargetedPathHit: (targeted?.hits ?? 0) > 0,
    topIps: topIpsResult.results ?? [],
    topPaths: topPathsResult.results ?? [],
  };
}

function formatDigestTrigger(reasons: DigestSendReason[]): string {
  const labels: Record<DigestSendReason, string> = {
    targeted_path: "hit on a targeted decoy path",
    volume: `${DIGEST_MIN_TOTAL_HITS}+ total hits`,
    distinct_ips: `${DIGEST_MIN_DISTINCT_IPS}+ distinct IPs`,
  };
  return `Sent because: ${reasons.map((r) => labels[r]).join("; ")}.`;
}

export function formatDailyDigest(
  stats: HoneypotDigestStats,
  reasons: DigestSendReason[],
): string {
  const lines = [
    formatDigestTrigger(reasons),
    `Acorn key server honeypot (24h): ${stats.totalHits} hit(s).`,
    "",
    "Top IPs:",
  ];
  if (stats.topIps.length === 0) {
    lines.push("  (none)");
  } else {
    for (const row of stats.topIps) {
      const country = row.country ?? "?";
      lines.push(`  ${row.ip} (${country}): ${row.hits}`);
    }
  }
  lines.push("", "Top paths:");
  if (stats.topPaths.length === 0) {
    lines.push("  (none)");
  } else {
    for (const row of stats.topPaths) {
      lines.push(`  ${row.path}: ${row.hits}`);
    }
  }
  return lines.join("\n");
}

export async function deliverDailyDigest(
  env: Env,
  stats: HoneypotDigestStats,
): Promise<void> {
  const reasons = digestSendReasons(stats);
  if (reasons.length === 0) {
    return;
  }
  await sendTelegram(env, formatDailyDigest(stats, reasons));
}

export async function runDailyDigest(env: Env): Promise<void> {
  const nowTs = Math.floor(Date.now() / 1000);
  await purgeOldHoneypotHits(env.DB, nowTs);
  const sinceTs = nowTs - 24 * 60 * 60;
  const stats = await loadDigestStats(env.DB, sinceTs);
  await deliverDailyDigest(env, stats);
}
