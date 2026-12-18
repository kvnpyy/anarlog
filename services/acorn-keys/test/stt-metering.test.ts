import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { DEFAULT_LIMITS, sttInstallRules } from "../src/config";
import {
  liveBilledSeconds,
  reconcileLiveBilling,
  refundReservedSeconds,
  reserve,
  reservedLiveBilledSeconds,
} from "../src/meter";
import {
  audioBytesPerSecondForEstimate,
  billedChannels,
  estimateBatchBilledSeconds,
} from "../src/stt";
import { STT_DAY, usage } from "./helpers";

describe("batch duration estimate", () => {
  const stereo = new URL(
    "https://keys.test/listen?model=nova-3&multichannel=true&channels=2&sample_rate=16000&encoding=linear16",
  );

  it("uses PCM byte rate for linear16 uploads instead of assuming mp3", () => {
    const fortyFiveMinBytes = 45 * 60 * 16_000 * 2 * 2;
    const estimate = estimateBatchBilledSeconds(
      fortyFiveMinBytes,
      "audio/wav",
      stereo,
      DEFAULT_LIMITS,
    );
    expect(estimate).toBe(45 * 60 * 2);
  });

  it("keeps mp3-sized uploads on the 64 kbps estimate", () => {
    const monoMp3 = new URL("https://keys.test/listen?model=nova-3");
    const ninetySeconds = 90 * 8_000;
    expect(
      estimateBatchBilledSeconds(
        ninetySeconds,
        "audio/mpeg",
        monoMp3,
        DEFAULT_LIMITS,
      ),
    ).toBe(90);
  });

  it("derives wav byte rate from sample_rate when encoding is omitted", () => {
    expect(
      audioBytesPerSecondForEstimate(
        "audio/wav",
        new URL(
          "https://keys.test/listen?model=nova-3&sample_rate=16000&channels=2",
        ),
      ),
    ).toBe(64_000);
  });

  it("does not double-count channels in billedChannels for mono uploads", () => {
    expect(billedChannels(new URL("https://x/?channels=2"))).toBe(1);
    expect(
      billedChannels(new URL("https://x/?channels=2&multichannel=true")),
    ).toBe(2);
  });
});

describe("live billing reconciliation", () => {
  it("matches reserved chunks to elapsed wall time × channels", () => {
    expect(liveBilledSeconds(90_000, 2)).toBe(180);
    expect(liveBilledSeconds(1_000, 1)).toBe(1);
  });

  it("refunds spare upfront seconds on a short close", async () => {
    const key = `install:${crypto.randomUUID()}`;
    const chunk = 120;
    const rules = sttInstallRules(DEFAULT_LIMITS);
    const reservation = await reserve(
      env,
      key,
      rules.map((rule) => ({ rule, amount: chunk })),
    );
    expect(reservation.install[0].amount).toBe(chunk);
    expect(reservedLiveBilledSeconds([reservation])).toBe(chunk);

    await reconcileLiveBilling(env, [reservation], 4);
    const installId = key.slice("install:".length);
    expect((await usage(installId, [STT_DAY]))["stt:seconds:day"]).toBe(4);
  });

  it("corrects over-reservation when periodic ticks outpaced real time", async () => {
    const key = `install:${crypto.randomUUID()}`;
    const chunk = 60;
    const rules = sttInstallRules(DEFAULT_LIMITS);
    const first = await reserve(
      env,
      key,
      rules.map((rule) => ({ rule, amount: chunk })),
    );
    const second = await reserve(
      env,
      key,
      rules.map((rule) => ({ rule, amount: chunk })),
    );
    expect(reservedLiveBilledSeconds([first, second])).toBe(120);

    await reconcileLiveBilling(env, [first, second], 90);
    const installId = key.slice("install:".length);
    expect((await usage(installId, [STT_DAY]))["stt:seconds:day"]).toBe(90);
  });

  it("refunds a reservation that never streamed", async () => {
    const key = `install:${crypto.randomUUID()}`;
    const chunk = 80;
    const rules = sttInstallRules(DEFAULT_LIMITS);
    const reservation = await reserve(
      env,
      key,
      rules.map((rule) => ({ rule, amount: chunk })),
    );
    await refundReservedSeconds(env, reservation);
    const installId = key.slice("install:".length);
    expect((await usage(installId, [STT_DAY]))["stt:seconds:day"]).toBe(0);
  });
});
