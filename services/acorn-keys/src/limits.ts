export type LimitWindow = "minute" | "hour" | "day" | "month";

export type LimitRule = {
  name: string;
  window: LimitWindow;
  limit: number;
  proLimit?: number;
  unit:
    | "requests"
    | "spend"
    | "seconds"
    | "emails"
    | "registrations"
    | "attempts";
};

export type LimitCharge = {
  rule: LimitRule;
  amount: number;
};

export type LimitDenial = {
  rule: string;
  window: LimitWindow;
  unit: LimitRule["unit"];
  limit: number;
  used: number;
  retryAfterSeconds: number;
};

export type LimitDecision =
  | { ok: true; at: number; remaining: Record<string, number> }
  | { ok: false; denial: LimitDenial };

export function windowStart(window: LimitWindow, now: number): number {
  const date = new Date(now);
  switch (window) {
    case "minute":
      return Math.floor(now / 60_000) * 60_000;
    case "hour":
      return Math.floor(now / 3_600_000) * 3_600_000;
    case "day":
      return Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate(),
      );
    case "month":
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  }
}

export function windowEnd(window: LimitWindow, now: number): number {
  const date = new Date(now);
  switch (window) {
    case "minute":
      return windowStart(window, now) + 60_000;
    case "hour":
      return windowStart(window, now) + 3_600_000;
    case "day":
      return Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate() + 1,
      );
    case "month":
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  }
}

export function effectiveLimit(rule: LimitRule, isPro: boolean): number {
  return isPro && rule.proLimit !== undefined ? rule.proLimit : rule.limit;
}

/**
 * Checks every charge against its rule before anything is recorded, so a
 * request either consumes all of its budgets or none of them.
 */
export function evaluateCharges(
  charges: LimitCharge[],
  used: (rule: LimitRule) => number,
  isPro: boolean,
  now: number,
): LimitDecision {
  const remaining: Record<string, number> = {};
  for (const { rule, amount } of charges) {
    const limit = effectiveLimit(rule, isPro);
    const current = used(rule);
    if (current + amount > limit) {
      return {
        ok: false,
        denial: {
          rule: rule.name,
          window: rule.window,
          unit: rule.unit,
          limit,
          used: current,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((windowEnd(rule.window, now) - now) / 1000),
          ),
        },
      };
    }
    remaining[rule.name] = limit - current - amount;
  }
  return { ok: true, at: now, remaining };
}
