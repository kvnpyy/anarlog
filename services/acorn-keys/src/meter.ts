import { type LimitScope, limitError } from "./errors";
import type { LimitCharge, LimitDecision, LimitRule } from "./limits";

export type Reservation = {
  at: number;
  installKey: string;
  install: LimitCharge[];
  global: LimitCharge[];
};

const OK: LimitDecision = { ok: true, at: 0, remaining: {} };

function negate(charges: LimitCharge[]): LimitCharge[] {
  return charges.map(({ rule, amount }) => ({ rule, amount: -amount }));
}

/**
 * Charges the caller's own budget and the shared global budget together. If
 * either refuses, whatever the other one recorded is refunded and the request
 * is rejected with the matching 429/402 error.
 */
export async function reserve(
  env: Env,
  installKey: string,
  install: LimitCharge[],
  global: LimitCharge[] = [],
  scope: LimitScope = "install",
): Promise<Reservation> {
  const at = Date.now();
  const installStub = env.LIMITER.getByName(installKey);
  const globalStub = env.LIMITER.getByName("global");
  const [installDecision, globalDecision] = await Promise.all([
    install.length > 0 ? installStub.reserve(install, at) : OK,
    global.length > 0 ? globalStub.reserve(global, at) : OK,
  ]);

  if (installDecision.ok && globalDecision.ok) {
    return { at, installKey, install, global };
  }

  const refunds: Promise<void>[] = [];
  if (installDecision.ok && install.length > 0) {
    refunds.push(installStub.adjust(negate(install), at));
  }
  if (globalDecision.ok && global.length > 0) {
    refunds.push(globalStub.adjust(negate(global), at));
  }
  await Promise.all(refunds);

  if (!installDecision.ok) {
    throw limitError(installDecision.denial, scope);
  }
  if (!globalDecision.ok) {
    throw limitError(globalDecision.denial, "global");
  }
  throw new Error("unreachable");
}

/**
 * Replaces the reserved amount of every `unit` charge with `actual`. Request
 * counters are left alone: a request that ran still counts as a request.
 */
export async function settle(
  env: Env,
  reservation: Reservation,
  unit: LimitRule["unit"],
  actual: number,
): Promise<void> {
  const delta = (charges: LimitCharge[]) =>
    charges
      .filter(({ rule }) => rule.unit === unit)
      .map(({ rule, amount }) => ({ rule, amount: actual - amount }))
      .filter(({ amount }) => amount !== 0);

  const installDelta = delta(reservation.install);
  const globalDelta = delta(reservation.global);
  await Promise.all([
    installDelta.length > 0
      ? env.LIMITER.getByName(reservation.installKey).adjust(
          installDelta,
          reservation.at,
        )
      : undefined,
    globalDelta.length > 0
      ? env.LIMITER.getByName("global").adjust(globalDelta, reservation.at)
      : undefined,
  ]);
}

export function charge(rules: LimitRule[], amount: number): LimitCharge[] {
  return rules.map((rule) => ({ rule, amount }));
}

export function installKey(installId: string): string {
  return `install:${installId}`;
}
