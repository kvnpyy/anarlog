import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sha256Hex } from "../src/auth";
import {
  call,
  mockFetch,
  postJson,
  registerInstall,
  withLimits,
} from "./helpers";

const PATH = "/v1/pro/invites/redeem";

async function newInviteHash(): Promise<string> {
  const hash = await sha256Hex(`invite-${crypto.randomUUID()}`);
  await env.DB.prepare(
    "INSERT INTO invite_codes (hash, note) VALUES (?, 'test')",
  )
    .bind(hash)
    .run();
  return hash;
}

async function redeem(
  token: string,
  hash: unknown,
  testEnv: Env = env,
): Promise<{ status: number; body: unknown }> {
  const { response } = await call(PATH, postJson(token, { hash }), testEnv);
  return { status: response.status, body: await response.json() };
}

async function isPro(token: string): Promise<boolean> {
  const { response } = await call("/v1/me", { token });
  return ((await response.json()) as { pro: boolean }).pro;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Pro invite redemption", () => {
  it("seeds the codes that shipped in the app", async () => {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM invite_codes WHERE note = 'shipped-in-app'",
    ).first<{
      count: number;
    }>();
    expect(row?.count).toBe(16);
  });

  it("grants Pro once and reports later attempts as used", async () => {
    const hash = await newInviteHash();
    const first = await registerInstall();
    const second = await registerInstall();

    expect(await redeem(first.token, hash)).toEqual({
      status: 200,
      body: { status: "ok" },
    });
    expect(await isPro(first.token)).toBe(true);

    expect(await redeem(second.token, hash)).toEqual({
      status: 200,
      body: { status: "used" },
    });
    expect(await isPro(second.token)).toBe(false);

    // The redeeming install can retry (e.g. after a crash) without burning the code.
    expect(await redeem(first.token, hash)).toEqual({
      status: 200,
      body: { status: "ok" },
    });
  });

  it("lets exactly one of many concurrent redemptions win", async () => {
    const hash = await newInviteHash();
    const installs = await Promise.all(
      Array.from({ length: 8 }, () => registerInstall()),
    );
    const results = await Promise.all(
      installs.map(({ token }) => redeem(token, hash)),
    );

    const statuses = results.map(
      (result) => (result.body as { status: string }).status,
    );
    expect(statuses.filter((status) => status === "ok")).toHaveLength(1);
    expect(statuses.filter((status) => status === "used")).toHaveLength(7);

    const row = await env.DB.prepare(
      "SELECT redeemed_install_id FROM invite_codes WHERE hash = ?",
    )
      .bind(hash)
      .first<{ redeemed_install_id: string }>();
    const winner = installs[statuses.indexOf("ok")];
    expect(row?.redeemed_install_id).toBe(winner.installId);
  });

  it("rejects unknown and malformed codes", async () => {
    const { token } = await registerInstall();
    expect((await redeem(token, await sha256Hex("never-issued"))).body).toEqual(
      { status: "invalid" },
    );
    expect((await redeem(token, "not-a-hash")).body).toEqual({
      status: "invalid",
    });
    expect((await redeem(token, 42)).body).toEqual({ status: "invalid" });
  });

  it("limits guessing", async () => {
    const limited = withLimits({ invites: { attemptsPerHour: 3 } });
    const { token } = await registerInstall(limited);
    for (let i = 0; i < 3; i++) {
      expect(
        (await redeem(token, await sha256Hex(`guess-${i}`), limited)).status,
      ).toBe(200);
    }
    const blocked = await redeem(token, await sha256Hex("guess-4"), limited);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ error: { code: "rate_limited" } });
  });

  it("honors codes already redeemed through the old GitHub ledger", async () => {
    const hash = await newInviteHash();
    const legacy = {
      ...env,
      LEGACY_INVITE_LEDGER_URL: "https://ledger.test/redeemed.json",
    } as Env;
    const spy = mockFetch((request) => {
      expect(request.url).toBe("https://ledger.test/redeemed.json");
      return Response.json({ redeemed: [hash.toUpperCase()] });
    });
    const { token } = await registerInstall();

    expect((await redeem(token, hash, legacy)).body).toEqual({
      status: "used",
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await isPro(token)).toBe(false);

    const row = await env.DB.prepare(
      "SELECT redeemed_install_id FROM invite_codes WHERE hash = ?",
    )
      .bind(hash)
      .first<{ redeemed_install_id: string }>();
    expect(row?.redeemed_install_id).toBe("legacy-ledger");
  });

  it("fails closed when the old ledger can't be read", async () => {
    const hash = await newInviteHash();
    const legacy = {
      ...env,
      LEGACY_INVITE_LEDGER_URL: "https://ledger.test/redeemed.json",
    } as Env;
    mockFetch(() => new Response("oops", { status: 500 }));
    const { token } = await registerInstall();

    expect((await redeem(token, hash, legacy)).status).toBe(503);
    const row = await env.DB.prepare(
      "SELECT redeemed_at FROM invite_codes WHERE hash = ?",
    )
      .bind(hash)
      .first<{ redeemed_at: number | null }>();
    expect(row?.redeemed_at).toBeNull();
  });
});
