import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { DEFAULT_LIMITS, resolveLimits } from "../src/config";
import {
  evaluateCharges,
  type LimitRule,
  windowEnd,
  windowStart,
} from "../src/limits";

const minuteRule: LimitRule = {
  name: "t:minute",
  window: "minute",
  limit: 3,
  unit: "requests",
};
const dayRule: LimitRule = {
  name: "t:day",
  window: "day",
  limit: 10,
  proLimit: 30,
  unit: "spend",
};

describe("resolveLimits", () => {
  it("merges overrides given as an object or as JSON text", () => {
    expect(resolveLimits({ llm: { freeDailyMicroUsd: 5 } }).llm).toMatchObject({
      freeDailyMicroUsd: 5,
      requestsPerMinute: 20,
    });
    expect(
      resolveLimits('{"email":{"perInstallDaily":2}}').email.perInstallDaily,
    ).toBe(2);
    expect(resolveLimits("not json")).toEqual(DEFAULT_LIMITS);
    expect(resolveLimits(undefined)).toEqual(DEFAULT_LIMITS);
  });
});

describe("windows", () => {
  it("uses UTC calendar boundaries", () => {
    const at = Date.UTC(2026, 11, 31, 23, 59, 30);
    expect(windowStart("minute", at)).toBe(Date.UTC(2026, 11, 31, 23, 59));
    expect(windowStart("hour", at)).toBe(Date.UTC(2026, 11, 31, 23));
    expect(windowStart("day", at)).toBe(Date.UTC(2026, 11, 31));
    expect(windowStart("month", at)).toBe(Date.UTC(2026, 11, 1));
    expect(windowEnd("month", at)).toBe(Date.UTC(2027, 0, 1));
    expect(windowEnd("day", at)).toBe(Date.UTC(2027, 0, 1));
  });
});

describe("evaluateCharges", () => {
  it("is all-or-nothing and reports the first exceeded rule", () => {
    const used = (rule: LimitRule) => (rule.name === "t:day" ? 9 : 0);
    const decision = evaluateCharges(
      [
        { rule: minuteRule, amount: 1 },
        { rule: dayRule, amount: 2 },
      ],
      used,
      false,
      Date.now(),
    );
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.denial.rule).toBe("t:day");
      expect(decision.denial.window).toBe("day");
      expect(decision.denial.retryAfterSeconds).toBeGreaterThan(0);
    }
  });

  it("applies the Pro limit for Pro installs", () => {
    const used = () => 9;
    expect(
      evaluateCharges([{ rule: dayRule, amount: 2 }], used, true, Date.now())
        .ok,
    ).toBe(true);
  });
});

describe("UsageLimiter", () => {
  it("never lets concurrent reservations overspend a budget", async () => {
    const stub = env.LIMITER.getByName(`test:${crypto.randomUUID()}`);
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        stub.reserve([{ rule: minuteRule, amount: 1 }]),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect((await stub.usage([minuteRule])).used["t:minute"]).toBe(3);
  });

  it("refunds and settles reservations, never below zero", async () => {
    const stub = env.LIMITER.getByName(`test:${crypto.randomUUID()}`);
    const at = Date.now();
    await stub.reserve([{ rule: dayRule, amount: 8 }], at);
    await stub.adjust([{ rule: dayRule, amount: -5 }], at);
    expect((await stub.usage([dayRule])).used["t:day"]).toBe(3);
    await stub.adjust([{ rule: dayRule, amount: -50 }], at);
    expect((await stub.usage([dayRule])).used["t:day"]).toBe(0);
  });

  it("raises caps after a Pro grant and stacks timed grants", async () => {
    const stub = env.LIMITER.getByName(`test:${crypto.randomUUID()}`);
    const now = Date.now();
    expect((await stub.reserve([{ rule: dayRule, amount: 20 }], now)).ok).toBe(
      false,
    );

    const first = await stub.grantPro(30, now);
    const second = await stub.grantPro(30, now);
    expect(second! - first!).toBe(30 * 86_400_000);
    expect((await stub.reserve([{ rule: dayRule, amount: 20 }], now)).ok).toBe(
      true,
    );

    expect(await stub.grantPro(null, now)).toBeNull();
    expect(await stub.proStatus(now)).toEqual({ pro: true, until: null });
    await stub.grantPro(30, now);
    expect(await stub.proStatus(now)).toEqual({ pro: true, until: null });
  });
});
