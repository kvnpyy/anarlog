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

export const TELEMETRY_PROP_KEYS = [
  "duration_bucket",
  "result",
  "error_category",
  "format",
  "provider",
  "first_open_marker",
] as const;

export type TelemetryPropKey = (typeof TELEMETRY_PROP_KEYS)[number];

export const DURATION_BUCKETS = [
  "under_5m",
  "5_to_15m",
  "15_to_60m",
  "over_60m",
] as const;

export type DurationBucket = (typeof DURATION_BUCKETS)[number];

export const UPDATE_CHECK_RESULTS = ["none", "available", "error"] as const;
export type UpdateCheckResult = (typeof UPDATE_CHECK_RESULTS)[number];

export const UPDATE_ERROR_CATEGORIES = [
  "download",
  "install",
  "verify",
  "unknown",
] as const;
export type UpdateErrorCategory = (typeof UPDATE_ERROR_CATEGORIES)[number];

export const EXPORT_FORMATS = ["md", "txt", "org"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const CALENDAR_PROVIDERS = ["google", "apple"] as const;
export type CalendarProvider = (typeof CALENDAR_PROVIDERS)[number];

export const FIRST_OPEN_MARKERS = ["local_install"] as const;
export type FirstOpenMarker = (typeof FIRST_OPEN_MARKERS)[number];

export type TelemetryEventProps = {
  app_first_opened: { first_open_marker: FirstOpenMarker };
  app_started: Record<string, never>;
  onboarding_completed: Record<string, never>;
  first_recording_started: Record<string, never>;
  recording_completed: { duration_bucket: DurationBucket };
  summary_generated: Record<string, never>;
  chat_message_sent: Record<string, never>;
  note_shared: Record<string, never>;
  note_exported: { format: ExportFormat };
  calendar_connected: { provider: CalendarProvider };
  update_check: { result: UpdateCheckResult };
  update_download_started: Record<string, never>;
  update_installed: Record<string, never>;
  update_failed: { error_category: UpdateErrorCategory };
};

const EVENT_NAME_SET = new Set<string>(TELEMETRY_EVENT_NAMES);

export function isTelemetryEventName(name: string): name is TelemetryEventName {
  return EVENT_NAME_SET.has(name);
}

const PROPS_BY_EVENT: Record<TelemetryEventName, readonly TelemetryPropKey[]> =
  {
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

export function propsForEvent(
  name: TelemetryEventName,
): readonly TelemetryPropKey[] {
  return PROPS_BY_EVENT[name];
}

export function assertTelemetryProps<
  Name extends TelemetryEventName,
  Props extends TelemetryEventProps[Name],
>(name: Name, props: Props) {
  const allowed = new Set(propsForEvent(name));
  for (const key of Object.keys(props ?? {})) {
    if (!allowed.has(key as TelemetryPropKey)) {
      throw new Error(
        `Telemetry event "${name}" must not include property "${key}".`,
      );
    }
  }
}

export function recordingDurationBucket(seconds: number): DurationBucket {
  if (seconds < 300) return "under_5m";
  if (seconds < 900) return "5_to_15m";
  if (seconds < 3600) return "15_to_60m";
  return "over_60m";
}
