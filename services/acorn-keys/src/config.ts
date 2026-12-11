import type { LimitRule } from "./limits";

export type ModelPrice = {
  inputPerMTok: number;
  outputPerMTok: number;
};

export type Limits = {
  llm: {
    allowedModels: Record<string, ModelPrice>;
    maxOutputTokens: number;
    maxRequestBytes: number;
    requestsPerMinute: number;
    requestsPerHour: number;
    freeDailyMicroUsd: number;
    freeMonthlyMicroUsd: number;
    proDailyMicroUsd: number;
    proMonthlyMicroUsd: number;
    globalDailyMicroUsd: number;
  };
  /** STT budgets are Deepgram-billed seconds: a two-channel (mic + system audio) minute counts twice. */
  stt: {
    allowedModelPrefixes: string[];
    maxUploadBytes: number;
    connectionsPerHour: number;
    meterChunkSeconds: number;
    freeDailySeconds: number;
    freeMonthlySeconds: number;
    proDailySeconds: number;
    proMonthlySeconds: number;
    globalDailySeconds: number;
  };
  email: {
    perInstallDaily: number;
    globalDaily: number;
  };
  registrations: {
    perIpDaily: number;
    globalDaily: number;
  };
  invites: {
    attemptsPerHour: number;
  };
  google: {
    requestsPerHour: number;
  };
};

export const DEFAULT_LIMITS: Limits = {
  llm: {
    allowedModels: {
      "claude-haiku-4-5": { inputPerMTok: 1, outputPerMTok: 5 },
      "claude-sonnet-5-5": { inputPerMTok: 3, outputPerMTok: 15 },
    },
    maxOutputTokens: 8192,
    maxRequestBytes: 1_500_000,
    requestsPerMinute: 20,
    requestsPerHour: 300,
    freeDailyMicroUsd: 1_000_000,
    freeMonthlyMicroUsd: 10_000_000,
    proDailyMicroUsd: 3_000_000,
    proMonthlyMicroUsd: 30_000_000,
    globalDailyMicroUsd: 100_000_000,
  },
  stt: {
    allowedModelPrefixes: ["nova-3", "nova-2"],
    maxUploadBytes: 100 * 1024 * 1024,
    connectionsPerHour: 60,
    meterChunkSeconds: 60,
    freeDailySeconds: 4 * 3600,
    freeMonthlySeconds: 40 * 3600,
    proDailySeconds: 8 * 3600,
    proMonthlySeconds: 80 * 3600,
    globalDailySeconds: 200 * 3600,
  },
  email: {
    perInstallDaily: 15,
    globalDaily: 90,
  },
  registrations: {
    perIpDaily: 10,
    globalDaily: 5000,
  },
  invites: {
    attemptsPerHour: 10,
  },
  google: {
    requestsPerHour: 60,
  },
};

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Record<string, unknown>
    ? DeepPartial<T[K]>
    : T[K];
};

function parseLimitOverrides(raw: unknown): DeepPartial<Limits> {
  // Dashboard and `wrangler dev --var` values arrive as JSON text.
  if (typeof raw === "string") {
    try {
      return parseLimitOverrides(JSON.parse(raw));
    } catch {
      return {};
    }
  }
  return (raw && typeof raw === "object" ? raw : {}) as DeepPartial<Limits>;
}

export function resolveLimits(raw: unknown): Limits {
  const overrides = parseLimitOverrides(raw);
  return {
    llm: {
      ...DEFAULT_LIMITS.llm,
      ...overrides.llm,
      allowedModels:
        (overrides.llm?.allowedModels as Limits["llm"]["allowedModels"]) ??
        DEFAULT_LIMITS.llm.allowedModels,
    },
    stt: {
      ...DEFAULT_LIMITS.stt,
      ...overrides.stt,
      allowedModelPrefixes:
        (overrides.stt?.allowedModelPrefixes as string[] | undefined) ??
        DEFAULT_LIMITS.stt.allowedModelPrefixes,
    },
    email: { ...DEFAULT_LIMITS.email, ...overrides.email },
    registrations: {
      ...DEFAULT_LIMITS.registrations,
      ...overrides.registrations,
    },
    invites: { ...DEFAULT_LIMITS.invites, ...overrides.invites },
    google: { ...DEFAULT_LIMITS.google, ...overrides.google },
  };
}

export function llmInstallRules(limits: Limits): LimitRule[] {
  return [
    {
      name: "llm:requests:minute",
      window: "minute",
      limit: limits.llm.requestsPerMinute,
      unit: "requests",
    },
    {
      name: "llm:requests:hour",
      window: "hour",
      limit: limits.llm.requestsPerHour,
      unit: "requests",
    },
    {
      name: "llm:spend:day",
      window: "day",
      limit: limits.llm.freeDailyMicroUsd,
      proLimit: limits.llm.proDailyMicroUsd,
      unit: "spend",
    },
    {
      name: "llm:spend:month",
      window: "month",
      limit: limits.llm.freeMonthlyMicroUsd,
      proLimit: limits.llm.proMonthlyMicroUsd,
      unit: "spend",
    },
  ];
}

export function llmGlobalRules(limits: Limits): LimitRule[] {
  return [
    {
      name: "llm:spend:day",
      window: "day",
      limit: limits.llm.globalDailyMicroUsd,
      unit: "spend",
    },
  ];
}

export function sttInstallRules(limits: Limits): LimitRule[] {
  return [
    {
      name: "stt:seconds:day",
      window: "day",
      limit: limits.stt.freeDailySeconds,
      proLimit: limits.stt.proDailySeconds,
      unit: "seconds",
    },
    {
      name: "stt:seconds:month",
      window: "month",
      limit: limits.stt.freeMonthlySeconds,
      proLimit: limits.stt.proMonthlySeconds,
      unit: "seconds",
    },
  ];
}

export function sttConnectionRule(limits: Limits): LimitRule {
  return {
    name: "stt:connections:hour",
    window: "hour",
    limit: limits.stt.connectionsPerHour,
    unit: "requests",
  };
}

export function sttGlobalRules(limits: Limits): LimitRule[] {
  return [
    {
      name: "stt:seconds:day",
      window: "day",
      limit: limits.stt.globalDailySeconds,
      unit: "seconds",
    },
  ];
}
