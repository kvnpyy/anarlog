use std::collections::HashMap;

use crate::acorn_keyserver;

/// Google's Desktop OAuth clients still need `client_secret` at the token
/// endpoint, so the exchange goes through the key server, which adds it.
const TOKEN_FIELDS: &[&str] = &[
    "grant_type",
    "code",
    "redirect_uri",
    "code_verifier",
    "refresh_token",
];

#[derive(serde::Serialize, specta::Type)]
pub struct GoogleCalendarTokenResponse {
    pub status: u16,
    pub body: String,
}

#[tauri::command]
#[specta::specta]
pub async fn google_calendar_token(
    body: HashMap<String, String>,
) -> Result<GoogleCalendarTokenResponse, String> {
    let form = google_calendar_token_form(body);
    let keyserver = acorn_keyserver::get()?;
    let url = keyserver.endpoint("/v1/google/token");
    let response = keyserver
        .send(|client, token| {
            client
                .post(url.clone())
                .bearer_auth(token)
                .timeout(std::time::Duration::from_secs(30))
                .json(&form)
        })
        .await?;
    let status = response.status().as_u16();
    let body = response.text().await.unwrap_or_default();
    // Google's own errors pass through for the OAuth flow to interpret; the
    // key server's errors (limits, outages) become a plain message.
    if let Some(message) = acorn_keyserver::keyserver_error_message(&body) {
        return Err(message);
    }
    Ok(GoogleCalendarTokenResponse { status, body })
}

fn google_calendar_token_form(body: HashMap<String, String>) -> HashMap<String, String> {
    body.into_iter()
        .filter(|(key, value)| TOKEN_FIELDS.contains(&key.as_str()) && !value.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_form_keeps_only_oauth_fields() {
        let form = google_calendar_token_form(HashMap::from([
            ("grant_type".into(), "authorization_code".into()),
            (
                "client_id".into(),
                "desktop.apps.googleusercontent.com".into(),
            ),
            ("code".into(), "auth-code".into()),
            ("client_secret".into(), "from-webview".into()),
            ("PATH".into(), "/etc/passwd".into()),
        ]));

        assert_eq!(
            form.get("grant_type").map(String::as_str),
            Some("authorization_code")
        );
        assert_eq!(form.get("code").map(String::as_str), Some("auth-code"));
        assert!(!form.contains_key("client_secret"));
        assert!(!form.contains_key("client_id"));
        assert!(!form.contains_key("PATH"));
    }
}
