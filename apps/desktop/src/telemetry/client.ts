import { getIdentifier, getVersion } from "@tauri-apps/api/app";
import { platform, version as osVersion } from "@tauri-apps/plugin-os";

import {
  assertTelemetryProps,
  type TelemetryEventName,
  type TelemetryEventProps,
} from "./schema";

import { commands as tauriCommands } from "~/types/tauri.gen";

const HEARTBEAT_STORAGE_KEY = "acorn:telemetry:last-heartbeat-ms";
const HEARTBEAT_INTERVAL_MS = 24 * 60 * 60 * 1000;

let telemetryPaused = true;
let flushQueue: Promise<void> = Promise.resolve();
const pendingEvents: Array<{
  name: TelemetryEventName;
  ts: number;
  props?: Record<string, string | number | boolean>;
}> = [];

export function setTelemetryPaused(paused: boolean) {
  telemetryPaused = paused;
  if (!paused) {
    void flushPendingTelemetry();
    void maybeSendHeartbeat(true);
  }
}

export function isTelemetryPaused() {
  return telemetryPaused;
}

export function trackTelemetryEvent<Name extends TelemetryEventName>(
  name: Name,
  props?: TelemetryEventProps[Name],
) {
  if (telemetryPaused) {
    return;
  }
  assertTelemetryProps(name, (props ?? {}) as TelemetryEventProps[Name]);
  pendingEvents.push({
    name,
    ts: Date.now(),
    props: props as Record<string, string | number | boolean> | undefined,
  });
  void flushPendingTelemetry();
}

async function flushPendingTelemetry() {
  flushQueue = flushQueue.then(async () => {
    if (telemetryPaused || pendingEvents.length === 0) {
      return;
    }
    const batch = pendingEvents.splice(0, 25);
    try {
      const result = await tauriCommands.acornTelemetryEvents(
        batch.map((event) => ({
          name: event.name,
          ts: event.ts,
          props: event.props ?? null,
        })),
      );
      if (result.status === "error") {
        pendingEvents.unshift(...batch);
        console.warn("[telemetry] event upload failed", result.error);
      }
    } catch (error) {
      pendingEvents.unshift(...batch);
      console.warn("[telemetry] event upload failed", error);
    }
  });
  await flushQueue;
}

async function resolveChannel() {
  if (await tauriCommands.isAppStoreBuild()) {
    return "app_store";
  }
  const identifier = await getIdentifier();
  if (identifier.includes("staging")) {
    return "staging";
  }
  return "stable";
}

export async function maybeSendHeartbeat(force = false) {
  if (telemetryPaused) {
    return;
  }

  const now = Date.now();
  if (!force) {
    try {
      const last = Number(localStorage.getItem(HEARTBEAT_STORAGE_KEY) ?? "0");
      if (Number.isFinite(last) && now - last < HEARTBEAT_INTERVAL_MS) {
        return;
      }
    } catch {}
  }

  try {
    const payload = {
      app_version: await getVersion(),
      platform: platform(),
      os_version: osVersion(),
      channel: await resolveChannel(),
    };
    const result = await tauriCommands.acornTelemetryHeartbeat(payload);
    if (result.status === "ok") {
      try {
        localStorage.setItem(HEARTBEAT_STORAGE_KEY, String(now));
      } catch {}
    } else {
      console.warn("[telemetry] heartbeat failed", result.error);
    }
  } catch (error) {
    console.warn("[telemetry] heartbeat failed", error);
  }
}

export async function flushTelemetryForExit() {
  await flushPendingTelemetry();
}
