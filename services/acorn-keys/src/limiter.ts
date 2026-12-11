import { DurableObject } from "cloudflare:workers";

import {
  evaluateCharges,
  type LimitCharge,
  type LimitDecision,
  type LimitRule,
  windowStart,
} from "./limits";

const PRO_FOREVER = Number.MAX_SAFE_INTEGER;

/**
 * One instance per install (named `install:<id>`), per hashed client IP
 * (`ip:<hash>`), plus a single `global` instance. Counters live in the
 * object's SQLite storage, so a check-and-charge is atomic: two concurrent
 * requests can't both spend the last of a budget.
 */
export class UsageLimiter extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS counters (
          rule TEXT NOT NULL,
          window_start INTEGER NOT NULL,
          used REAL NOT NULL,
          PRIMARY KEY (rule, window_start)
        );
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
    });
  }

  reserve(charges: LimitCharge[], now: number = Date.now()): LimitDecision {
    const isPro = this.isPro(now);
    const decision = evaluateCharges(
      charges,
      (rule) => this.used(rule, now),
      isPro,
      now,
    );
    if (!decision.ok) {
      return decision;
    }
    for (const { rule, amount } of charges) {
      this.add(rule, amount, now);
    }
    return decision;
  }

  /** Corrects a reservation once the real cost is known. `at` is the reservation time. */
  adjust(charges: LimitCharge[], at: number): void {
    for (const { rule, amount } of charges) {
      if (amount !== 0) {
        this.add(rule, amount, at);
      }
    }
  }

  usage(
    rules: LimitRule[],
    now: number = Date.now(),
  ): { pro: boolean; used: Record<string, number> } {
    const used: Record<string, number> = {};
    for (const rule of rules) {
      used[rule.name] = this.used(rule, now);
    }
    return { pro: this.isPro(now), used };
  }

  /** `days === null` grants Pro with no end date. Extra days stack onto time already left. */
  grantPro(days: number | null, now: number = Date.now()): number | null {
    const current = this.proUntil();
    let next: number;
    if (days === null || current === PRO_FOREVER) {
      next = PRO_FOREVER;
    } else {
      const base = current !== null && current > now ? current : now;
      next = base + days * 86_400_000;
    }
    this.ctx.storage.sql.exec(
      "INSERT INTO meta (key, value) VALUES ('pro_until', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      String(next),
    );
    return next === PRO_FOREVER ? null : next;
  }

  proStatus(now: number = Date.now()): { pro: boolean; until: number | null } {
    const until = this.proUntil();
    return {
      pro: until !== null && until > now,
      until: until === PRO_FOREVER ? null : until,
    };
  }

  private isPro(now: number): boolean {
    const until = this.proUntil();
    return until !== null && until > now;
  }

  private proUntil(): number | null {
    const row = this.ctx.storage.sql
      .exec<{ value: string }>("SELECT value FROM meta WHERE key = 'pro_until'")
      .toArray()[0];
    return row ? Number(row.value) : null;
  }

  private used(rule: LimitRule, now: number): number {
    const row = this.ctx.storage.sql
      .exec<{ used: number }>(
        "SELECT used FROM counters WHERE rule = ? AND window_start = ?",
        rule.name,
        windowStart(rule.window, now),
      )
      .toArray()[0];
    return row?.used ?? 0;
  }

  private add(rule: LimitRule, amount: number, at: number): void {
    const start = windowStart(rule.window, at);
    this.ctx.storage.sql.exec(
      `INSERT INTO counters (rule, window_start, used) VALUES (?, ?, ?)
       ON CONFLICT(rule, window_start) DO UPDATE SET used = used + excluded.used`,
      rule.name,
      start,
      amount,
    );
    this.ctx.storage.sql.exec(
      "UPDATE counters SET used = 0 WHERE rule = ? AND window_start = ? AND used < 0",
      rule.name,
      start,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM counters WHERE rule = ? AND window_start < ?",
      rule.name,
      start,
    );
  }
}
