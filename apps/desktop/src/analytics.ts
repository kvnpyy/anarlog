import { trackTelemetryEvent } from "~/telemetry/client";
import {
  isTelemetryEventName,
  type ExportFormat,
  type TelemetryEventName,
  type TelemetryEventProps,
} from "~/telemetry/schema";

const EVENT_ALIASES: Record<string, TelemetryEventName> = {
  message_sent: "chat_message_sent",
  share_created: "note_shared",
  session_exported: "note_exported",
};

function mapLegacyProps(
  name: TelemetryEventName,
  properties: Record<string, unknown>,
): TelemetryEventProps[TelemetryEventName] | null {
  if (name === "note_exported") {
    const format = properties.format;
    if (format === "md" || format === "txt" || format === "org") {
      return { format: format satisfies ExportFormat };
    }
    return null;
  }
  if (name === "app_first_opened") {
    const marker = properties.first_open_marker;
    if (marker === "local_install") {
      return { first_open_marker: "local_install" };
    }
    return { first_open_marker: "local_install" };
  }
  if (Object.keys(properties).length === 0) {
    return {} as TelemetryEventProps[TelemetryEventName];
  }
  return properties as TelemetryEventProps[TelemetryEventName];
}

export function trackAnalyticsEvent(
  event: string,
  properties: Record<string, unknown> = {},
) {
  const resolved = EVENT_ALIASES[event] ?? event;
  if (!isTelemetryEventName(resolved)) {
    return;
  }
  const props = mapLegacyProps(resolved, properties);
  if (props === null) {
    return;
  }
  try {
    trackTelemetryEvent(resolved, props);
  } catch (error) {
    console.warn(`[telemetry] dropped ${resolved}`, error);
  }
}
