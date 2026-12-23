import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";

import * as honeypot from "../src/honeypot";
import {
  formatDailyDigest,
  HONEYPOT_DECOY_PATHS,
  REAL_KEYSERVER_PATHS,
} from "../src/honeypot";
import worker from "../src/index";
import { call, mockFetch, registerInstall } from "./helpers";

function telegramFetchCalls(
  fetchMock: ReturnType<typeof mockFetch>,
): unknown[][] {
  return fetchMock.mock.calls.filter((call) =>
    String(call[0]).includes("api.telegram.org"),
  );
}

describe.sequential("honeypot", () => {
  describe("honeypot decoys", () => {
    it("does not overlap real key-server paths", () => {
      const real = new Set<string>(REAL_KEYSERVER_PATHS);
      const overlap = HONEYPOT_DECOY_PATHS.filter((path) => real.has(path));
      expect(overlap).toEqual([]);
    });

    it.each(HONEYPOT_DECOY_PATHS)(
      "returns a generic 403 JSON body for %s",
      async (path) => {
        const { response } = await call(path, { method: "GET" });
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          error: {
            code: "forbidden",
            message: "You do not have permission to access this resource.",
          },
        });
      },
    );

    it("leaves real routes unchanged", async () => {
      const health = await call("/healthz");
      expect(health.response.status).toBe(200);
      expect(await health.response.text()).toBe("ok");

      const missing = await call("/v1/me");
      expect(missing.response.status).toBe(401);

      const { token } = await registerInstall();
      const me = await call("/v1/me", { token });
      expect(me.response.status).toBe(200);

      const unknown = await call("/v1/no-such-route", { token });
      expect(unknown.response.status).toBe(404);
    });

    it("logs decoy hits in D1 without blocking the response", async () => {
      const ip = "203.0.113.99";
      const before = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM honeypot_hits`,
      ).first<{ n: number }>();

      const { response } = await call("/admin", {
        method: "POST",
        ip,
        headers: {
          "user-agent": "scanner/1.0 " + "x".repeat(300),
        },
      });
      expect(response.status).toBe(403);

      const row = await env.DB.prepare(
        `SELECT path, method, ip, country, user_agent FROM honeypot_hits
       WHERE ip = ? ORDER BY id DESC LIMIT 1`,
      )
        .bind(ip)
        .first<{
          path: string;
          method: string;
          ip: string;
          country: string | null;
          user_agent: string;
        }>();

      expect(row).toMatchObject({
        path: "/admin",
        method: "POST",
        ip,
      });
      expect(row?.user_agent.length).toBeLessThanOrEqual(256);
      const after = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM honeypot_hits`,
      ).first<{ n: number }>();
      expect((after?.n ?? 0) - (before?.n ?? 0)).toBe(1);
    });
  });

  describe.sequential("honeypot digest", () => {
    it("formats targeted paths, first IPs, and noise summary", () => {
      const stats = {
        targetedHitCount: 3,
        noiseHitCount: 12,
        hasTargetedPathHit: true,
        targetedPaths: [
          { path: "/api/admin/keys", hits: 2 },
          { path: "/api/v1/keys/dump", hits: 1 },
        ],
        targetedIps: [
          { ip: "198.51.100.1", country: "US", path: "/api/admin/keys" },
          { ip: "198.51.100.2", country: null, path: "/api/v1/keys/dump" },
        ],
      };
      const text = formatDailyDigest(stats);
      expect(text).toContain("targeted decoy path");
      expect(text).toContain("3 targeted hit(s)");
      expect(text).toContain("/api/admin/keys: 2");
      expect(text).toContain("198.51.100.1 (US): /api/admin/keys");
      expect(text).toContain("198.51.100.2 (?): /api/v1/keys/dump");
      expect(text).toContain(
        "Scanner noise (/.env, /wp-admin, /admin): 12 hit(s)",
      );
      expect(text).not.toContain("Top IPs:");
    });

    it("skips Telegram when there were zero hits in the last day", async () => {
      const fetchMock = mockFetch(() => new Response("no"));
      await honeypot.deliverDailyDigest(env, {
        targetedHitCount: 0,
        noiseHitCount: 0,
        hasTargetedPathHit: false,
        targetedPaths: [],
        targetedIps: [],
      });
      expect(telegramFetchCalls(fetchMock)).toHaveLength(0);
      fetchMock.mockRestore();
    });

    it("skips Telegram for scanner noise only", async () => {
      const fetchMock = mockFetch(() => new Response("no"));
      await honeypot.deliverDailyDigest(
        {
          ...env,
          TELEGRAM_BOT_TOKEN: "123:abc",
          TELEGRAM_CHAT_ID: "-1001",
        } as Env,
        {
          targetedHitCount: 0,
          noiseHitCount: 3,
          hasTargetedPathHit: false,
          targetedPaths: [],
          targetedIps: [],
        },
      );
      expect(telegramFetchCalls(fetchMock)).toHaveLength(0);
      fetchMock.mockRestore();
    });

    it("skips Telegram for many /.env hits from many distinct IPs", async () => {
      const fetchMock = mockFetch(() => new Response("no"));
      await honeypot.deliverDailyDigest(
        {
          ...env,
          TELEGRAM_BOT_TOKEN: "123:abc",
          TELEGRAM_CHAT_ID: "-1001",
        } as Env,
        {
          targetedHitCount: 0,
          noiseHitCount: 8,
          hasTargetedPathHit: false,
          targetedPaths: [],
          targetedIps: [],
        },
      );
      expect(telegramFetchCalls(fetchMock)).toHaveLength(0);
      fetchMock.mockRestore();
    });

    it("does not send for high-volume noise even when secrets are configured", async () => {
      const fetchMock = mockFetch(() => new Response("no"));
      await honeypot.deliverDailyDigest(
        {
          ...env,
          TELEGRAM_BOT_TOKEN: "123:abc",
          TELEGRAM_CHAT_ID: "-1001",
        } as Env,
        {
          targetedHitCount: 0,
          noiseHitCount: 25,
          hasTargetedPathHit: false,
          targetedPaths: [],
          targetedIps: [],
        },
      );
      expect(telegramFetchCalls(fetchMock)).toHaveLength(0);
      fetchMock.mockRestore();
    });

    it("skips Telegram quietly when secrets are missing", async () => {
      const fetchMock = mockFetch(() => new Response("no"));
      await honeypot.deliverDailyDigest({ ...env } as Env, {
        targetedHitCount: 1,
        noiseHitCount: 0,
        hasTargetedPathHit: true,
        targetedPaths: [{ path: "/api/admin/keys", hits: 1 }],
        targetedIps: [
          { ip: "1.2.3.4", country: "US", path: "/api/admin/keys" },
        ],
      });
      expect(telegramFetchCalls(fetchMock)).toHaveLength(0);
      fetchMock.mockRestore();
    });

    it("sends when a targeted decoy path was hit", async () => {
      const bodies: string[] = [];
      const fetchMock = mockFetch(async (request) => {
        bodies.push(await request.text());
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

      await honeypot.deliverDailyDigest(
        {
          ...env,
          TELEGRAM_BOT_TOKEN: "123:abc",
          TELEGRAM_CHAT_ID: "-1001",
        } as Env,
        {
          targetedHitCount: 1,
          noiseHitCount: 0,
          hasTargetedPathHit: true,
          targetedPaths: [{ path: "/api/admin/keys", hits: 1 }],
          targetedIps: [
            { ip: "9.9.9.9", country: "US", path: "/api/admin/keys" },
          ],
        },
      );

      expect(telegramFetchCalls(fetchMock)).toHaveLength(1);
      expect(bodies[0]).toContain("targeted decoy path");
      expect(bodies[0]).toContain("1 targeted hit(s)");
      fetchMock.mockRestore();
    });

    it("sends for a single targeted hit even among scanner noise", async () => {
      const bodies: string[] = [];
      const fetchMock = mockFetch(async (request) => {
        bodies.push(await request.text());
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

      await honeypot.deliverDailyDigest(
        {
          ...env,
          TELEGRAM_BOT_TOKEN: "123:abc",
          TELEGRAM_CHAT_ID: "-1001",
        } as Env,
        {
          targetedHitCount: 1,
          noiseHitCount: 15,
          hasTargetedPathHit: true,
          targetedPaths: [{ path: "/api/v1/keys/dump", hits: 1 }],
          targetedIps: [
            { ip: "9.9.9.9", country: "NL", path: "/api/v1/keys/dump" },
          ],
        },
      );

      expect(telegramFetchCalls(fetchMock)).toHaveLength(1);
      expect(bodies[0]).toContain("/api/v1/keys/dump");
      expect(bodies[0]).toContain(
        "Scanner noise (/.env, /wp-admin, /admin): 15 hit(s)",
      );
      fetchMock.mockRestore();
    });
  });

  describe.sequential("honeypot immediate alert", () => {
    it("sends at most one immediate alert per hour when an IP crosses 20 hits", async () => {
      const ip = "203.0.113.200";
      const testEnv = {
        ...env,
        TELEGRAM_BOT_TOKEN: "123:abc",
        TELEGRAM_CHAT_ID: "-1001",
      } as Env;
      const fetchMock = mockFetch(
        () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );

      await env.DB.prepare(`DELETE FROM honeypot_meta WHERE key = ?`)
        .bind("last_immediate_alert_ts")
        .run();
      await env.DB.prepare(`DELETE FROM honeypot_hits WHERE ip = ?`)
        .bind(ip)
        .run();

      for (let i = 0; i < 21; i += 1) {
        await call("/.env", { ip, method: "GET" }, testEnv);
      }

      expect(telegramFetchCalls(fetchMock)).toHaveLength(1);
      fetchMock.mockRestore();
    });
  });

  describe("honeypot scheduled handler", () => {
    it("runs the daily digest on cron", async () => {
      const spy = vi.spyOn(honeypot, "runDailyDigest");
      spy.mockResolvedValue();
      const ctx = createExecutionContext();
      await worker.scheduled?.({} as ScheduledEvent, env, ctx);
      await waitOnExecutionContext(ctx);
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  describe.sequential("loadDigestStats", () => {
    it("aggregates targeted and noise rows separately", async () => {
      const since = Math.floor(Date.now() / 1000) + 86_400;
      const ipA = "198.51.250.1";
      const ipB = "198.51.250.2";
      const ipC = "198.51.250.3";
      for (const [ts, path, ip] of [
        [since, "/api/admin/keys", ipA],
        [since + 1, "/api/admin/keys", ipA],
        [since + 2, "/.env", ipB],
        [since + 3, "/api/v1/keys/dump", ipC],
        [since + 4, "/admin", ipB],
      ] as const) {
        await env.DB.prepare(
          `INSERT INTO honeypot_hits (ts, path, method, ip, country, asn, as_org, user_agent)
         VALUES (?, ?, 'GET', ?, 'US', NULL, NULL, 'digest-stats-test')`,
        )
          .bind(ts, path, ip)
          .run();
      }

      const stats = await honeypot.loadDigestStats(env.DB, since);
      expect(stats.targetedHitCount).toBe(3);
      expect(stats.noiseHitCount).toBe(2);
      expect(stats.hasTargetedPathHit).toBe(true);
      expect(stats.targetedPaths[0]).toMatchObject({
        path: "/api/admin/keys",
        hits: 2,
      });
      expect(stats.targetedIps[0]).toMatchObject({
        ip: ipA,
        path: "/api/admin/keys",
      });
      expect(stats.targetedIps[1]).toMatchObject({
        ip: ipC,
        path: "/api/v1/keys/dump",
      });
    });
  });

  describe.sequential("runDailyDigest", () => {
    it("purges rows older than 30 days even when the digest is skipped", async () => {
      const fetchMock = mockFetch(() => new Response("no"));
      const now = Math.floor(Date.now() / 1000);
      const staleTs = now - 31 * 24 * 60 * 60;
      await env.DB.prepare(`DELETE FROM honeypot_hits`).run();
      await env.DB.prepare(
        `INSERT INTO honeypot_hits (ts, path, method, ip, country, asn, as_org, user_agent)
         VALUES (?, '/admin', 'GET', '198.51.250.99', 'US', NULL, NULL, 'stale-row')`,
      )
        .bind(staleTs)
        .run();

      await honeypot.runDailyDigest({
        ...env,
        TELEGRAM_BOT_TOKEN: "123:abc",
        TELEGRAM_CHAT_ID: "-1001",
      } as Env);

      const row = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM honeypot_hits WHERE ip = ?`,
      )
        .bind("198.51.250.99")
        .first<{ n: number }>();
      expect(row?.n ?? 0).toBe(0);
      expect(telegramFetchCalls(fetchMock)).toHaveLength(0);
      fetchMock.mockRestore();
    });
  });
});
