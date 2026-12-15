export const TELEMETRY_EVENT_NAMES = [
  "app_first_opened",
  "app_started",
  "onboarding_completed",
  "first_recording_started",
  "recording_completed",
  "summary_generated",
  "chat_message_sent",
  "note_shared",
  "note_exported",
  "calendar_connected",
  "update_check",
  "update_download_started",
  "update_installed",
  "update_failed",
] as const;

export type TelemetryEventName = (typeof TELEMETRY_EVENT_NAMES)[number];

const EVENT_NAME_SET = new Set<string>(TELEMETRY_EVENT_NAMES);

export function isTelemetryEventName(name: string): name is TelemetryEventName {
  return EVENT_NAME_SET.has(name);
}

export const DURATION_BUCKETS = [
  "under_5m",
  "5_to_15m",
  "15_to_60m",
  "over_60m",
] as const;

export const UPDATE_CHECK_RESULTS = ["none", "available", "error"] as const;

export const UPDATE_ERROR_CATEGORIES = [
  "download",
  "install",
  "verify",
  "unknown",
] as const;

export const EXPORT_FORMATS = ["md", "txt", "org"] as const;

export const CALENDAR_PROVIDERS = ["google", "apple"] as const;

export const FIRST_OPEN_MARKERS = ["local_install"] as const;

const PROPS_BY_EVENT: Record<TelemetryEventName, readonly string[]> = {
  app_first_opened: ["first_open_marker"],
  app_started: [],
  onboarding_completed: [],
  first_recording_started: [],
  recording_completed: ["duration_bucket"],
  summary_generated: [],
  chat_message_sent: [],
  note_shared: [],
  note_exported: ["format"],
  calendar_connected: ["provider"],
  update_check: ["result"],
  update_download_started: [],
  update_installed: [],
  update_failed: ["error_category"],
};

const ENUM_VALUES: Record<string, readonly string[]> = {
  duration_bucket: DURATION_BUCKETS,
  result: UPDATE_CHECK_RESULTS,
  error_category: UPDATE_ERROR_CATEGORIES,
  format: EXPORT_FORMATS,
  provider: CALENDAR_PROVIDERS,
  first_open_marker: FIRST_OPEN_MARKERS,
};

export const MAX_EVENTS_PER_BATCH = 25;
export const MAX_BATCH_BYTES = 8_192;
export const MAX_HEARTBEAT_BYTES = 512;
export const MAX_STRING_PROP_LENGTH = 48;
export const MAX_EVENTS_PER_INSTALL_PER_HOUR = 120;
export const MAX_HEARTBEATS_PER_INSTALL_PER_HOUR = 6;

const CONTENT_LIKE_RE =
  /[@\\]|\.\.\/|\/users\/|\/home\/|https?:\/\//i;

export function propsAllowedForEvent(name: TelemetryEventName): Set<string> {
  return new Set(PROPS_BY_EVENT[name]);
}

export function validateTelemetryPropValue(
  key: string,
  value: unknown,
): value is string | number | boolean {
  if (value === null || value === undefined) {
    return false;
  }
  const allowed = ENUM_VALUES[key];
  if (allowed) {
    return typeof value === "string" && allowed.includes(value);
  }
  if (typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return true;
  }
  if (typeof value === "string") {
    if (value.length === 0 || value.length > MAX_STRING_PROP_LENGTH) {
      return false;
    }
    return !CONTENT_LIKE_RE.test(value);
  }
  return false;
}