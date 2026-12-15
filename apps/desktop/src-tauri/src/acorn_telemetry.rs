use serde::{Deserialize, Serialize};

use crate::acorn_keyserver;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct TelemetryHeartbeatPayload {
    pub app_version: String,
    pub platform: String,
    pub os_version: String,
    pub channel: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct TelemetryEventPayload {
    pub name: String,
    pub ts: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub props: Option<serde_json::Value>,
}

#[derive(Serialize)]
struct EventsBody<'a> {
    events: &'a [TelemetryEventPayload],
}

async fn post_no_content(path: &str, body: &impl Serialize) -> Result<(), String> {
    if !acorn_keyserver::configured() {
        return Ok(());
    }
    let keyserver = acorn_keyserver::get()?;
    let url = keyserver.endpoint(path);
    let response = keyserver
        .send(|client, token| client.post(url.clone()).bearer_auth(token).json(body))
        .await?;
    if response.status().is_success() || response.status() == reqwest::StatusCode::NO_CONTENT {
        return Ok(());
    }
    let status = response.status().as_u16();
    let text = response.text().await.unwrap_or_default();
    Err(acorn_keyserver::error_message(status, &text))
}

#[tauri::command]
#[specta::specta]
pub async fn acorn_telemetry_heartbeat(payload: TelemetryHeartbeatPayload) -> Result<(), String> {
    post_no_content("/v1/telemetry/heartbeat", &payload).await
}

#[tauri::command]
#[specta::specta]
pub async fn acorn_telemetry_events(events: Vec<TelemetryEventPayload>) -> Result<(), String> {
    if events.is_empty() {
        return Ok(());
    }
    post_no_content("/v1/telemetry/events", &EventsBody { events: &events }).await
}
