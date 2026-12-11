use serde::{Deserialize, Serialize};

use crate::acorn_keyserver;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct AcornShareStatus {
    pub code: String,
    pub qualified_count: i32,
    pub granted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct AcornShareRedeemResult {
    pub status: String,
    pub qualified_count: i32,
    pub granted_referrer: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct AcornShareInviteSendResult {
    pub sent: Vec<String>,
    pub failed: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct StatusResponse {
    status: String,
}

#[tauri::command]
#[specta::specta]
pub async fn acorn_register_share_code(
    code: String,
    referrer_email: String,
) -> Result<String, String> {
    let response: StatusResponse = acorn_keyserver::get()?
        .post_json(
            "/v1/share/register",
            &serde_json::json!({ "code": code, "referrer_email": referrer_email }),
        )
        .await?;
    Ok(response.status)
}

#[tauri::command]
#[specta::specta]
pub async fn acorn_send_share_invites(
    code: String,
    recipient_emails: Vec<String>,
) -> Result<AcornShareInviteSendResult, String> {
    acorn_keyserver::get()?
        .post_json(
            "/v1/share/invites",
            &serde_json::json!({ "code": code, "recipient_emails": recipient_emails }),
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn acorn_request_share_verify(
    code: String,
    referred_email: String,
) -> Result<AcornShareRedeemResult, String> {
    acorn_keyserver::get()?
        .post_json(
            "/v1/share/verify/request",
            &serde_json::json!({ "code": code, "referred_email": referred_email }),
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn acorn_confirm_share_verify(
    code: String,
    referred_email: String,
    otp: String,
) -> Result<AcornShareRedeemResult, String> {
    acorn_keyserver::get()?
        .post_json(
            "/v1/share/verify/confirm",
            &serde_json::json!({ "code": code, "referred_email": referred_email, "otp": otp }),
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn acorn_share_status(code: String) -> Result<AcornShareStatus, String> {
    acorn_keyserver::get()?
        .get_json("/v1/share/status", &[("code", code.as_str())])
        .await
}
