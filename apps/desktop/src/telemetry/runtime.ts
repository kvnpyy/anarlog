import { listen } from "@tauri-apps/api/event";

import { maybeSendHeartbeat, setTelemetryPaused } from "./client";

import { getStoredSettingValues } from "~/settings/queries";
import { resolveConfigValue } from "~/shared/config";

const HEARTBEAT_TIMER_MS = 60 * 60 * 1000;

let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

export async function bootstrapTelemetryConsent() {
  const stored = await getStoredSettingValues();
  const enabled = resolveConfigValue("telemetry_consent", stored);
  setTelemetryPaused(!enabled);
}

export function startTelemetryRuntime() {
  void bootstrapTelemetryConsent().then(() => {
    void maybeSendHeartbeat(true);
  });

  heartbeatTimer = setInterval(() => {
    void maybeSendHeartbeat(false);
  }, HEARTBEAT_TIMER_MS);

  void listen<{ enabled?: boolean }>("anlg:telemetry-consent-changed", () => {
    void bootstrapTelemetryConsent();
  });
}

export function stopTelemetryRuntime() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  }
}
