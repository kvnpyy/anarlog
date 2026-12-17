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
    it("formats top IPs and paths", () => {
      const text = formatDailyDigest({
        totalHits: 12,
        topIps: [
          { ip: "198.51.100.1", country: "US", hits: 7 },
          { ip: "198.51.100.2", country: null, hits: 3 },
        ],
        topPaths: [
          { path: "/admin", hits: 8 },
          { path: "/.env", hits: 4 },
        ],
      });
      expect(text).toContain("12 hit(s)");
      expect(text).toContain("198.51.100.1 (US): 7");
      expect(text).toContain("198.51.100.2 (?): 3");
      expect(text).toContain("/admin: 8");
      expect(text).toContain("/.env: 4");
    });

    it("skips Telegram when there were zero hits in the last day", async () => {
      const fetchMock = mockFetch(() => new Response("no"));
      await honeypot.deliverDailyDigest(env, {
        totalHits: 0,
        topIps: [],
        topPaths: [],
      });
      expect(telegramFetchCalls(fetchMock)).toHaveLength(0);
      fetchMock.mockRestore();
    });

    it("skips Telegram quietly when secrets are missing", async () => {
      const fetchMock = mockFetch(() => new Response("no"));
      await honeypot.deliverDailyDigest({ ...env } as Env, {
        totalHits: 3,
        topIps: [{ ip: "1.2.3.4", country: "US", hits: 3 }],
        topPaths: [{ path: "/admin", hits: 3 }],
      });
      expect(telegramFetchCalls(fetchMock)).toHaveLength(0);
      fetchMock.mockRestore();
    });

    it("sends a digest when hits exist and secrets are set", async () => {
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
          totalHits: 2,
          topIps: [{ ip: "9.9.9.9", country: "US", hits: 2 }],
          topPaths: [{ path: "/wp-admin", hits: 2 }],
        },
      );

      expect(telegramFetchCalls(fetchMock)).toHaveLength(1);
      expect(bodies[0]).toContain("2 hit(s)");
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
    it("aggregates recent rows", async () => {
      const since = Math.floor(Date.now() / 1000) + 86_400;
      const ipA = "198.51.250.1";
      const ipB = "198.51.250.2";
      for (const [ts, path, ip] of [
        [since, "/admin", ipA],
        [since + 1, "/admin", ipA],
        [since + 2, "/.env", ipB],
      ] as const) {
        await env.DB.prepare(
          `INSERT INTO honeypot_hits (ts, path, method, ip, country, asn, as_org, user_agent)
         VALUES (?, ?, 'GET', ?, 'US', NULL, NULL, 'digest-stats-test')`,
        )
          .bind(ts, path, ip)
          .run();
      }

      const stats = await honeypot.loadDigestStats(env.DB, since);
      expect(stats.totalHits).toBe(3);
      expect(stats.topIps[0]).toMatchObject({ ip: ipA, hits: 2 });
      expect(stats.topPaths[0]).toMatchObject({ path: "/admin", hits: 2 });
    });
  });
});
