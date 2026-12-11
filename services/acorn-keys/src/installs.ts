import { clientNetworkKey, mintInstallToken, newInstallId } from "./auth";
import type { Limits } from "./config";
import { installKey, reserve } from "./meter";

export async function registerInstall(
  request: Request,
  env: Env,
  limits: Limits,
): Promise<Response> {
  const body = await request
    .json<{ platform?: unknown; app_version?: unknown }>()
    .catch((): { platform?: unknown; app_version?: unknown } => ({}));
  const platform =
    typeof body.platform === "string" ? body.platform.slice(0, 32) : null;
  const appVersion =
    typeof body.app_version === "string" ? body.app_version.slice(0, 32) : null;

  const network = await clientNetworkKey(request, env.INSTALL_TOKEN_SECRET);
  await reserve(
    env,
    `ip:${network}`,
    [
      {
        rule: {
          name: "registrations:day",
          window: "day",
          limit: limits.registrations.perIpDaily,
          unit: "registrations",
        },
        amount: 1,
      },
    ],
    [
      {
        rule: {
          name: "registrations:day",
          window: "day",
          limit: limits.registrations.globalDaily,
          unit: "registrations",
        },
        amount: 1,
      },
    ],
    "ip",
  );

  const installId = newInstallId();
  await env.DB.prepare(
    "INSERT INTO installs (id, created_at, platform, app_version, network_hash) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(installId, Date.now(), platform, appVersion, network)
    .run();

  return Response.json(
    {
      install_id: installId,
      token: await mintInstallToken(env.INSTALL_TOKEN_SECRET, installId),
    },
    { status: 201 },
  );
}

export async function describeInstall(
  env: Env,
  installId: string,
  limits: Limits,
): Promise<Response> {
  const stub = env.LIMITER.getByName(installKey(installId));
  const [pro, usage] = await Promise.all([
    stub.proStatus(),
    stub.usage([
      {
        name: "llm:spend:day",
        window: "day",
        limit: limits.llm.freeDailyMicroUsd,
        unit: "spend",
      },
      {
        name: "llm:spend:month",
        window: "month",
        limit: limits.llm.freeMonthlyMicroUsd,
        unit: "spend",
      },
      {
        name: "stt:seconds:day",
        window: "day",
        limit: limits.stt.freeDailySeconds,
        unit: "seconds",
      },
      {
        name: "stt:seconds:month",
        window: "month",
        limit: limits.stt.freeMonthlySeconds,
        unit: "seconds",
      },
    ]),
  ]);
  const llmDaily = pro.pro
    ? limits.llm.proDailyMicroUsd
    : limits.llm.freeDailyMicroUsd;
  const sttDaily = pro.pro
    ? limits.stt.proDailySeconds
    : limits.stt.freeDailySeconds;
  return Response.json({
    install_id: installId,
    pro: pro.pro,
    pro_until: pro.until === null ? null : new Date(pro.until).toISOString(),
    usage: {
      llm_today_fraction: Math.min(
        1,
        (usage.used["llm:spend:day"] ?? 0) / llmDaily,
      ),
      stt_today_seconds: usage.used["stt:seconds:day"] ?? 0,
      stt_daily_seconds: sttDaily,
    },
  });
}
