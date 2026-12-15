import { HttpError } from "./errors";
import {
  isTelemetryEventName,
  MAX_BATCH_BYTES,
  MAX_EVENTS_PER_BATCH,
  MAX_EVENTS_PER_INSTALL_PER_HOUR,
  MAX_HEARTBEAT_BYTES,
  MAX_HEARTBEATS_PER_INSTALL_PER_HOUR,
  propsAllowedForEvent,
  validateTelemetryPropValue,
  type TelemetryEventName,
} from "./telemetry/schema";

type HeartbeatBody = {
  app_version?: unknown;
  platform?: unknown;
  os_version?: unknown;
  channel?: unknown;
};

type EventRow = {
  name: string;
  ts?: unknown;
  props?: unknown;
};

function trimString(value: unknown, max: number): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) {
    return null;
  }
  if (/[@\\]|\.\.\/|https?:\/\//i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function parseHeartbeatBody(body: unknown): {
  app_version: string | null;
  platform: string | null;
  os_version: string | null;
  channel: string | null;
} {
  if (!body || typeof body !== "object") {
    throw new HttpError(400, "invalid_request", "Invalid heartbeat body.");
  }
  const record = body as HeartbeatBody;
  return {
    app_version: trimString(record.app_version, 32),
    platform: trimString(record.platform, 32),
    os_version: trimString(record.os_version, 64),
    channel: trimString(record.channel, 16),
  };
}

function parseEventProps(
  name: TelemetryEventName,
  props: unknown,
): Record<string, string | number | boolean> {
  if (props === undefined || props === null) {
    return {};
  }
  if (typeof props !== "object" || Array.isArray(props)) {
    throw new HttpError(
      400,
      "invalid_request",
      "Event props must be an object.",
    );
  }
  const allowed = propsAllowedForEvent(name);
  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(props as Record<string, unknown>)) {
    if (!allowed.has(key)) {
      throw new HttpError(
        400,
        "invalid_request",
        `Unknown property "${key}" for event "${name}".`,
      );
    }
    if (!validateTelemetryPropValue(key, value)) {
      throw new HttpError(
        400,
        "invalid_request",
        `Invalid value for property "${key}".`,
      );
    }
    result[key] = value as string | number | boolean;
  }
  for (const required of allowed) {
    if (!(required in result)) {
      throw new HttpError(
        400,
        "invalid_request",
        `Missing required property "${required}" for event "${name}".`,
      );
    }
  }
  return result;
}

function parseEventsBody(
  body: unknown,
  appVersion: string | null,
  platform: string | null,
): Array<{
  name: TelemetryEventName;
  ts: number;
  app_version: string | null;
  platform: string | null;
  props: Record<string, string | number | boolean>;
}> {
  if (!body || typeof body !== "object") {
    throw new HttpError(400, "invalid_request", "Invalid events body.");
  }
  const events = (body as { events?: unknown }).events;
  if (!Array.isArray(events) || events.length === 0) {
    throw new HttpError(
      400,
      "invalid_request",
      "Events batch must be non-empty.",
    );
  }
  if (events.length > MAX_EVENTS_PER_BATCH) {
    throw new HttpError(400, "invalid_request", "Too many events in batch.");
  }

  const now = Date.now();
  const parsed = [];
  for (const raw of events as EventRow[]) {
    if (!raw || typeof raw !== "object") {
      throw new HttpError(400, "invalid_request", "Invalid event entry.");
    }
    const name = raw.name;
    if (typeof name !== "string" || !isTelemetryEventName(name)) {
      throw new HttpError(400, "invalid_request", "Unknown event name.");
    }
    let ts = now;
    if (raw.ts !== undefined) {
      if (
        typeof raw.ts !== "number" ||
        !Number.isInteger(raw.ts) ||
        raw.ts < 1_600_000_000_000 ||
        raw.ts > now + 60_000
      ) {
        throw new HttpError(400, "invalid_request", "Invalid event timestamp.");
      }
      ts = raw.ts;
    }
    const props = parseEventProps(name, raw.props);
    parsed.push({
      name,
      ts,
      app_version: appVersion,
      platform,
      props,
    });
  }
  return parsed;
}

async function countRecentEvents(
  env: Env,
  installId: string,
  sinceMs: number,
): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM telemetry_events WHERE install_id = ? AND ts >= ?",
  )
    .bind(installId, sinceMs)
    .first<{ c: number }>();
  return row?.c ?? 0;
}

async function countRecentHeartbeats(
  env: Env,
  installId: string,
  sinceMs: number,
): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM telemetry_heartbeat_log WHERE install_id = ? AND ts >= ?",
  )
    .bind(installId, sinceMs)
    .first<{ c: number }>();
  return row?.c ?? 0;
}

export async function postTelemetryHeartbeat(
  request: Request,
  env: Env,
  installId: string,
): Promise<Response> {
  const text = await request.text();
  if (text.length > MAX_HEARTBEAT_BYTES) {
    throw new HttpError(400, "invalid_request", "Heartbeat payload too large.");
  }
  let body: unknown = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, "invalid_request", "Invalid heartbeat JSON.");
    }
  }
  const fields = parseHeartbeatBody(body);

  const since = Date.now() - 60 * 60 * 1000;
  const recent = await countRecentHeartbeats(env, installId, since);
  if (recent >= MAX_HEARTBEATS_PER_INSTALL_PER_HOUR) {
    throw new HttpError(429, "rate_limited", "Heartbeat rate limit exceeded.");
  }

  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO telemetry_heartbeat_log (install_id, ts) VALUES (?, ?)",
    ).bind(installId, now),
    env.DB.prepare(
      `UPDATE installs SET
      last_seen = ?,
      app_version = COALESCE(?, app_version),
      platform = COALESCE(?, platform),
      os_version = COALESCE(?, os_version),
      channel = COALESCE(?, channel)
    WHERE id = ?`,
    ).bind(
      now,
      fields.app_version,
      fields.platform,
      fields.os_version,
      fields.channel,
      installId,
    ),
  ]);

  return new Response(null, { status: 204 });
}

export async function postTelemetryEvents(
  request: Request,
  env: Env,
  installId: string,
): Promise<Response> {
  const text = await request.text();
  if (text.length > MAX_BATCH_BYTES) {
    throw new HttpError(400, "invalid_request", "Events payload too large.");
  }
  let body: unknown = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, "invalid_request", "Invalid events JSON.");
    }
  }
  const installRow = await env.DB.prepare(
    "SELECT app_version, platform FROM installs WHERE id = ?",
  )
    .bind(installId)
    .first<{ app_version: string | null; platform: string | null }>();
  if (!installRow) {
    throw new HttpError(404, "not_found", "Install not found.");
  }

  const events = parseEventsBody(
    body,
    installRow.app_version,
    installRow.platform,
  );

  const since = Date.now() - 60 * 60 * 1000;
  const recent = await countRecentEvents(env, installId, since);
  if (recent + events.length > MAX_EVENTS_PER_INSTALL_PER_HOUR) {
    throw new HttpError(429, "rate_limited", "Event rate limit exceeded.");
  }

  const stmt = env.DB.prepare(
    `INSERT INTO telemetry_events (install_id, name, ts, app_version, platform, props)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const batch = events.map((event) =>
    stmt.bind(
      installId,
      event.name,
      event.ts,
      event.app_version,
      event.platform,
      JSON.stringify(event.props),
    ),
  );
  await env.DB.batch(batch);

  const now = Date.now();
  await env.DB.prepare("UPDATE installs SET last_seen = ? WHERE id = ?")
    .bind(now, installId)
    .run();

  return new Response(null, { status: 204 });
}

function requireAnalyticsAdmin(request: Request, env: Env): void {
  const expected = env.ANALYTICS_ADMIN_TOKEN?.trim();
  if (!expected) {
    throw new HttpError(
      503,
      "misconfigured",
      "Analytics summary is not configured.",
    );
  }
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token || token !== expected) {
    throw new HttpError(401, "unauthorized", "Invalid analytics token.");
  }
}

function dayStartMs(dayOffset: number, now = Date.now()): number {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime() - dayOffset * 86_400_000;
}

async function scalar(
  env: Env,
  sql: string,
  ...bind: unknown[]
): Promise<number> {
  const row = await env.DB.prepare(sql)
    .bind(...bind)
    .first<{ v: number }>();
  return row?.v ?? 0;
}

export async function getTelemetrySummary(
  request: Request,
  env: Env,
): Promise<Response> {
  requireAnalyticsAdmin(request, env);
  const now = Date.now();
  const dauSince = now - 86_400_000;
  const wauSince = now - 7 * 86_400_000;
  const mauSince = now - 30 * 86_400_000;
  const active7dSince = wauSince;

  const dau = await scalar(
    env,
    "SELECT COUNT(DISTINCT id) AS v FROM installs WHERE last_seen >= ?",
    dauSince,
  );
  const wau = await scalar(
    env,
    "SELECT COUNT(DISTINCT id) AS v FROM installs WHERE last_seen >= ?",
    wauSince,
  );
  const mau = await scalar(
    env,
    "SELECT COUNT(DISTINCT id) AS v FROM installs WHERE last_seen >= ?",
    mauSince,
  );

  const newInstallsPerDay: Array<{ day: string; count: number }> = [];
  for (let i = 0; i < 30; i++) {
    const start = dayStartMs(i, now);
    const end = start + 86_400_000;
    const count = await scalar(
      env,
      "SELECT COUNT(*) AS v FROM installs WHERE created_at >= ? AND created_at < ?",
      start,
      end,
    );
    newInstallsPerDay.push({
      day: new Date(start).toISOString().slice(0, 10),
      count,
    });
  }

  const versionRows = await env.DB.prepare(
    `SELECT COALESCE(app_version, 'unknown') AS version, COUNT(*) AS count
     FROM installs
     WHERE last_seen >= ?
     GROUP BY app_version
     ORDER BY count DESC`,
  )
    .bind(active7dSince)
    .all<{ version: string; count: number }>();

  const platformRows = await env.DB.prepare(
    `SELECT COALESCE(platform, 'unknown') AS platform, COUNT(*) AS count
     FROM installs
     WHERE last_seen >= ?
     GROUP BY platform
     ORDER BY count DESC`,
  )
    .bind(active7dSince)
    .all<{ platform: string; count: number }>();

  const funnelEvents = [
    "app_started",
    "app_first_opened",
    "onboarding_completed",
    "first_recording_started",
    "recording_completed",
    "summary_generated",
  ] as const;
  const activationFunnel: Record<string, number> = {};
  for (const name of funnelEvents) {
    activationFunnel[name] = await scalar(
      env,
      "SELECT COUNT(DISTINCT install_id) AS v FROM telemetry_events WHERE name = ?",
      name,
    );
  }

  const retention = await buildRetentionCohorts(env, now);

  const updateInstalled = await scalar(
    env,
    "SELECT COUNT(*) AS v FROM telemetry_events WHERE name = 'update_installed'",
  );
  const updateFailed = await scalar(
    env,
    "SELECT COUNT(*) AS v FROM telemetry_events WHERE name = 'update_failed'",
  );

  return Response.json({
    generated_at: now,
    dau,
    wau,
    mau,
    new_installs_per_day: newInstallsPerDay,
    version_distribution_active_7d: versionRows.results ?? [],
    platform_split_active_7d: platformRows.results ?? [],
    activation_funnel: activationFunnel,
    retention_cohorts: retention,
    updates: { installed: updateInstalled, failed: updateFailed },
  });
}

async function buildRetentionCohorts(env: Env, now: number) {
  const cohortDayMs = 86_400_000;
  const cohorts: Array<{
    cohort_day: string;
    size: number;
    d1: number;
    d7: number;
    d30: number;
  }> = [];

  for (let i = 1; i <= 30; i++) {
    const cohortStart = dayStartMs(i, now);
    const cohortEnd = cohortStart + cohortDayMs;
    const cohortInstalls = await env.DB.prepare(
      "SELECT id, created_at FROM installs WHERE created_at >= ? AND created_at < ?",
    )
      .bind(cohortStart, cohortEnd)
      .all<{ id: string; created_at: number }>();
    const ids = cohortInstalls.results ?? [];
    if (ids.length === 0) {
      continue;
    }
    const size = ids.length;
    let d1 = 0;
    let d7 = 0;
    let d30 = 0;
    for (const row of ids) {
      const activeOnDay = async (offset: number) => {
        const start = cohortStart + offset * cohortDayMs;
        const end = start + cohortDayMs;
        const eventHit = await scalar(
          env,
          "SELECT COUNT(*) AS v FROM telemetry_events WHERE install_id = ? AND ts >= ? AND ts < ?",
          row.id,
          start,
          end,
        );
        if (eventHit > 0) {
          return true;
        }
        const heart = await env.DB.prepare(
          "SELECT COUNT(*) AS v FROM telemetry_heartbeat_log WHERE install_id = ? AND ts >= ? AND ts < ?",
        )
          .bind(row.id, start, end)
          .first<{ v: number }>();
        return (heart?.v ?? 0) > 0;
      };
      if (await activeOnDay(1)) d1 += 1;
      if (await activeOnDay(7)) d7 += 1;
      if (await activeOnDay(30)) d30 += 1;
    }
    cohorts.push({
      cohort_day: new Date(cohortStart).toISOString().slice(0, 10),
      size,
      d1,
      d7,
      d30,
    });
  }
  return cohorts;
}
