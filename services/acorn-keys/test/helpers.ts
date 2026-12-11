import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";

import { DEFAULT_LIMITS, type Limits } from "../src/config";
import worker from "../src/index";
import type { LimitRule } from "../src/limits";

let ipCounter = 0;

export function uniqueIp(): string {
  ipCounter += 1;
  return `198.51.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export function withLimits(overrides: DeepPartial<Limits>): Env {
  const merged = structuredClone(DEFAULT_LIMITS) as Limits;
  for (const [section, values] of Object.entries(overrides)) {
    Object.assign((merged as Record<string, object>)[section], values);
  }
  return { ...env, LIMITS: merged } as unknown as Env;
}

export async function call(
  path: string,
  init: RequestInit & { token?: string; ip?: string } = {},
  testEnv: Env = env,
  { waitForBackground = true }: { waitForBackground?: boolean } = {},
): Promise<{ response: Response; ctx: ExecutionContext }> {
  const headers = new Headers(init.headers);
  if (init.token) {
    headers.set("authorization", `Bearer ${init.token}`);
  }
  headers.set("cf-connecting-ip", init.ip ?? "203.0.113.7");
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request(`https://keys.test${path}`, { ...init, headers }) as Request<
      unknown,
      IncomingRequestCfProperties
    >,
    testEnv,
    ctx,
  );
  if (waitForBackground) {
    await waitOnExecutionContext(ctx);
  }
  return { response, ctx };
}

export async function registerInstall(
  testEnv: Env = env,
): Promise<{ installId: string; token: string }> {
  const { response } = await call(
    "/v1/installs",
    {
      method: "POST",
      body: JSON.stringify({ platform: "test", app_version: "0.0.0" }),
      ip: uniqueIp(),
    },
    testEnv,
  );
  if (response.status !== 201) {
    throw new Error(
      `registration failed: ${response.status} ${await response.text()}`,
    );
  }
  const body = await response.json<{ install_id: string; token: string }>();
  return { installId: body.install_id, token: body.token };
}

export function postJson(
  token: string,
  body: unknown,
  headers: Record<string, string> = {},
): RequestInit & {
  token: string;
} {
  return {
    method: "POST",
    token,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}

export async function usage(
  installId: string,
  rules: LimitRule[],
): Promise<Record<string, number>> {
  return (await env.LIMITER.getByName(`install:${installId}`).usage(rules))
    .used;
}

export async function globalUsage(
  rules: LimitRule[],
): Promise<Record<string, number>> {
  return (await env.LIMITER.getByName("global").usage(rules)).used;
}

export function mockFetch(
  handler: (request: Request) => Response | Promise<Response>,
) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) =>
      handler(new Request(input, init)),
    );
}

export const SPEND_DAY: LimitRule = {
  name: "llm:spend:day",
  window: "day",
  limit: 0,
  unit: "spend",
};
export const STT_DAY: LimitRule = {
  name: "stt:seconds:day",
  window: "day",
  limit: 0,
  unit: "seconds",
};
export const EMAIL_DAY: LimitRule = {
  name: "email:day",
  window: "day",
  limit: 0,
  unit: "emails",
};
