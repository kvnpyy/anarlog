import { describe, expect, it } from "vitest";

import {
  assertTelemetryProps,
  recordingDurationBucket,
} from "./schema";

describe("telemetry schema", () => {
  it("rejects unknown telemetry props", () => {
    expect(() =>
      assertTelemetryProps("note_exported", {
        format: "md",
        session_id: "x",
      } as never),
    ).toThrow(/must not include property/);
  });

  it("buckets recording duration safely", () => {
    expect(recordingDurationBucket(30)).toBe("under_5m");
    expect(recordingDurationBucket(600)).toBe("5_to_15m");
    expect(recordingDurationBucket(1800)).toBe("15_to_60m");
    expect(recordingDurationBucket(7200)).toBe("over_60m");
  });
});