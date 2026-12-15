import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

import { call, postJson, registerInstall } from "./helpers";

const ADMIN_TOKEN = "test-analytics-admin-token";

function withAdminToken(testEnv: Env = env): Env {
  return { ...testEnv, ANALYTICS_ADMIN_TOKEN: ADMIN_TOKEN } as Env;
}

describe("telemetry ingestion", () => {
  let token: string;

  beforeEach(async () => {
    const install = await registerInstall();
    token = install.token;
  });

  it("accepts heartbeat and events with allowlisted fields", async () => {
    const heartbeat = await call(
      "/v1/telemetry/heartbeat",
      postJson(token, {
        app_version: "1.0.0",
        platform: "linux",
        os_version: "Ubuntu 24.04",
        channel: "stable",
      }),
    );
    expect(heartbeat.response.status).toBe(204);

    const events = await call(
      "/v1/telemetry/events",
      postJson(token, {
        events: [
          { name: "app_started", ts: Date.now() },
          {
            name: "recording_completed",
            props: { duration_bucket: "under_5m" },
          },
        ],
      }),
    );
    expect(events.response.status).toBe(204);
  });

  it("rejects unknown event names", async () => {
    const { response } = await call(
      "/v1/telemetry/events",
      postJson(token, {
        events: [{ name: "session_title_changed" }],
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Unknown event name");
  });

  it("rejects unknown props", async () => {
    const { response } = await call(
      "/v1/telemetry/events",
      postJson(token, {
        events: [
          {
            name: "note_exported",
            props: { session_id: "secret", format: "md" },
          },
        ],
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Unknown property");
  });

  it("rejects oversized payloads and content-like strings", async () => {
    const huge = await call("/v1/telemetry/events", {
      method: "POST",
      token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        events: [{ name: "app_started" }],
      }).padEnd(9000, " "),
    });
    expect(huge.response.status).toBe(400);

    const emailLike = await call(
      "/v1/telemetry/events",
      postJson(token, {
        events: [
          {
            name: "update_failed",
            props: { error_category: "unknown@evil.com" },
          },
        ],
      }),
    );
    expect(emailLike.response.status).toBe(400);
  });
});

describe("telemetry summary", () => {
  it("requires admin bearer token", async () => {
    const misconfigured = await call("/v1/telemetry/summary", {
      method: "GET",
    });
    expect(misconfigured.response.status).toBe(503);

    const unauthorized = await call(
      "/v1/telemetry/summary",
      {
        method: "GET",
        headers: { authorization: "Bearer wrong-token" },
      },
      withAdminToken(),
    );
    expect(unauthorized.response.status).toBe(401);
  });

  it("returns aggregate metrics", async () => {
    const { installId, token } = await registerInstall(withAdminToken());

    await call(
      "/v1/telemetry/heartbeat",
      postJson(token, { app_version: "2.0.0", platform: "macos" }),
      withAdminToken(),
    );
    await call(
      "/v1/telemetry/events",
      postJson(token, {
        events: [
          { name: "app_started" },
          { name: "onboarding_completed" },
          { name: "update_installed" },
        ],
      }),
      withAdminToken(),
    );

    const { response } = await call(
      "/v1/telemetry/summary",
      {
        method: "GET",
        headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      },
      withAdminToken(),
    );
    expect(response.status).toBe(200);
    const body = await response.json<{
      dau: number;
      activation_funnel: Record<string, number>;
      updates: { installed: number; failed: number };
    }>();
    expect(body.dau).toBeGreaterThanOrEqual(1);
    expect(body.activation_funnel.app_started).toBeGreaterThanOrEqual(1);
    expect(body.updates.installed).toBeGreaterThanOrEqual(1);
    expect(installId.length).toBeGreaterThan(10);
  });
});
