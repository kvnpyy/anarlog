//! Client for the acorn-keys Worker (`services/acorn-keys`), which holds the
//! API keys for Acorn's hosted AI, transcription, share email, Pro invites, and
//! Google Calendar. The app only stores a per-install token.

use std::{
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};

use serde::{Deserialize, Serialize, de::DeserializeOwned};

const DEFAULT_KEYSERVER_URL: &str = "https://keys.useacorn.app";
const CREDENTIAL_FILE: &str = "acorn-install.json";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

pub const UNREACHABLE_MESSAGE: &str =
    "Couldn’t reach Acorn’s servers. Check your internet connection and try again.";

static KEYSERVER: OnceLock<Option<Keyserver>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct InstallCredential {
    install_id: String,
    token: String,
}

pub struct Keyserver {
    base: reqwest::Url,
    credential_path: Option<PathBuf>,
    client: reqwest::Client,
    app_version: String,
    credential: tokio::sync::Mutex<Option<InstallCredential>>,
}

/// `ACORN_KEYSERVER_URL` at runtime wins over the value baked in at build
/// time, which wins over the production default. An empty value or `off`
/// turns hosted features off.
fn configured_url() -> Result<Option<reqwest::Url>, String> {
    let raw = std::env::var("ACORN_KEYSERVER_URL")
        .ok()
        .or_else(|| option_env!("ACORN_KEYSERVER_URL").map(str::to_string))
        .unwrap_or_else(|| DEFAULT_KEYSERVER_URL.to_string());
    parse_keyserver_url(&raw)
}

fn parse_keyserver_url(raw: &str) -> Result<Option<reqwest::Url>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("off") {
        return Ok(None);
    }
    let url = reqwest::Url::parse(trimmed).map_err(|error| format!("{trimmed}: {error}"))?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    match url.scheme() {
        "https" => Ok(Some(url)),
        "http" if loopback => Ok(Some(url)),
        _ => Err(format!("{trimmed}: the key server must use HTTPS")),
    }
}

pub fn init(app_data_dir: Option<PathBuf>, app_version: String) {
    let keyserver = match configured_url() {
        Ok(Some(base)) => Some(Keyserver::new(base, app_data_dir, app_version)),
        Ok(None) => {
            tracing::info!("acorn_keyserver_disabled");
            None
        }
        Err(error) => {
            tracing::error!(%error, "acorn_keyserver_invalid_url");
            None
        }
    };
    if KEYSERVER.set(keyserver).is_err() {
        return;
    }
    if let Some(keyserver) = get_opt() {
        let stored = keyserver
            .credential
            .try_lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|credential| credential.token.clone()));
        keyserver.publish_stt_endpoint(stored.as_deref());
        tauri::async_runtime::spawn(keyserver.warm_up());
    }
}

fn get_opt() -> Option<&'static Keyserver> {
    KEYSERVER.get().and_then(Option::as_ref)
}

pub fn configured() -> bool {
    get_opt().is_some()
}

pub fn get() -> Result<&'static Keyserver, String> {
    get_opt().ok_or_else(|| "Acorn’s hosted features are turned off in this build.".to_string())
}

impl Keyserver {
    fn new(base: reqwest::Url, app_data_dir: Option<PathBuf>, app_version: String) -> Self {
        let credential_path = app_data_dir.map(|dir| dir.join(CREDENTIAL_FILE));
        let stored = credential_path.as_deref().and_then(read_credential);
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(format!("Acorn/{app_version}"))
            .build()
            .expect("reqwest client");
        Self {
            base,
            credential_path,
            client,
            app_version,
            credential: tokio::sync::Mutex::new(stored),
        }
    }

    pub fn endpoint(&self, path: &str) -> reqwest::Url {
        let mut url = self.base.clone();
        let joined = format!("{}{}", url.path().trim_end_matches('/'), path);
        url.set_path(&joined);
        url.set_query(None);
        url
    }

    /// Registers once on first launch, then checks the stored token so a
    /// server-side secret rotation is picked up before the user needs it.
    async fn warm_up(&'static self) {
        let mut delay = Duration::from_secs(5);
        for _ in 0..8 {
            let me = self
                .send(|client, token| {
                    client
                        .get(self.endpoint("/v1/me"))
                        .bearer_auth(token)
                        .timeout(REQUEST_TIMEOUT)
                })
                .await;
            match me {
                Ok(response) if response.status().is_success() => return,
                Ok(response) => {
                    tracing::warn!(status = %response.status(), "acorn_keyserver_check_failed");
                    return;
                }
                Err(error) => {
                    tracing::warn!(%error, "acorn_keyserver_unreachable");
                    tokio::time::sleep(delay).await;
                    delay = (delay * 3).min(Duration::from_secs(600));
                }
            }
        }
    }

    pub async fn token(&self) -> Result<String, String> {
        let mut guard = self.credential.lock().await;
        if let Some(credential) = guard.as_ref() {
            return Ok(credential.token.clone());
        }
        let credential = self.register().await?;
        let token = credential.token.clone();
        *guard = Some(credential);
        Ok(token)
    }

    async fn renew(&self, rejected: &str) -> Result<String, String> {
        let mut guard = self.credential.lock().await;
        if let Some(current) = guard.as_ref()
            && current.token != rejected
        {
            return Ok(current.token.clone());
        }
        let credential = self.register().await?;
        let token = credential.token.clone();
        *guard = Some(credential);
        Ok(token)
    }

    async fn register(&self) -> Result<InstallCredential, String> {
        let response = self
            .client
            .post(self.endpoint("/v1/installs"))
            .timeout(REQUEST_TIMEOUT)
            .json(&serde_json::json!({
                "platform": std::env::consts::OS,
                "app_version": self.app_version,
            }))
            .send()
            .await
            .map_err(|_| UNREACHABLE_MESSAGE.to_string())?;
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(error_message(status.as_u16(), &body));
        }
        let credential: InstallCredential =
            serde_json::from_str(&body).map_err(|_| error_message(status.as_u16(), ""))?;
        if let Some(path) = &self.credential_path
            && let Err(error) = write_credential(path, &credential)
        {
            tracing::warn!(%error, "acorn_install_credential_not_saved");
        }
        self.publish_stt_endpoint(Some(&credential.token));
        tracing::info!("acorn_install_registered");
        Ok(credential)
    }

    fn publish_stt_endpoint(&self, token: Option<&str>) {
        tauri_plugin_transcription::set_acorn_hosted_stt(Some(
            tauri_plugin_transcription::AcornHostedStt {
                base_url: self.endpoint("/v1/stt/deepgram").to_string(),
                token: token.map(str::to_string),
            },
        ));
    }

    /// Sends a request with the install token. A 401 means the token is
    /// unknown to the server (e.g. its signing secret was rotated), so the app
    /// registers again and retries once.
    pub async fn send(
        &self,
        build: impl Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
    ) -> Result<reqwest::Response, String> {
        let token = self.token().await?;
        let response = build(&self.client, &token)
            .send()
            .await
            .map_err(|_| UNREACHABLE_MESSAGE.to_string())?;
        if response.status() != reqwest::StatusCode::UNAUTHORIZED {
            return Ok(response);
        }
        let token = self.renew(&token).await?;
        build(&self.client, &token)
            .send()
            .await
            .map_err(|_| UNREACHABLE_MESSAGE.to_string())
    }

    pub async fn post_json<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &serde_json::Value,
    ) -> Result<T, String> {
        let url = self.endpoint(path);
        let response = self
            .send(|client, token| {
                client
                    .post(url.clone())
                    .bearer_auth(token)
                    .timeout(REQUEST_TIMEOUT)
                    .json(body)
            })
            .await?;
        read_json(response).await
    }

    pub async fn get_json<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, String> {
        let url = self.endpoint(path);
        let response = self
            .send(|client, token| {
                client
                    .get(url.clone())
                    .bearer_auth(token)
                    .timeout(REQUEST_TIMEOUT)
                    .query(query)
            })
            .await?;
        read_json(response).await
    }
}

async fn read_json<T: DeserializeOwned>(response: reqwest::Response) -> Result<T, String> {
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(error_message(status.as_u16(), &body));
    }
    serde_json::from_str(&body).map_err(|_| error_message(status.as_u16(), ""))
}

/// The key server's own errors: `{"error":{"code":"...","message":"..."}}`.
/// Upstream bodies that are passed through (Google, Anthropic) use other
/// shapes and return `None`.
pub fn keyserver_error_message(body: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    let error = value.get("error")?.as_object()?;
    error.get("code")?.as_str()?;
    error
        .get("message")?
        .as_str()
        .map(str::to_string)
        .filter(|message| !message.is_empty())
}

pub fn error_message(status: u16, body: &str) -> String {
    if let Some(message) = keyserver_error_message(body) {
        return message;
    }
    match status {
        402 | 429 => "Acorn’s usage limit was reached. Try again later.".into(),
        403 => "This Acorn install was blocked from hosted features.".into(),
        500..=599 => "Acorn’s servers had a problem. Try again in a moment.".into(),
        _ => format!("Acorn’s servers returned an unexpected response (HTTP {status})."),
    }
}

fn read_credential(path: &Path) -> Option<InstallCredential> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text)
        .ok()
        .filter(|credential: &InstallCredential| !credential.token.trim().is_empty())
}

fn write_credential(path: &Path, credential: &InstallCredential) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(credential)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyserver_url_requires_https_except_loopback() {
        assert_eq!(
            parse_keyserver_url("https://keys.useacorn.app")
                .unwrap()
                .unwrap()
                .as_str(),
            "https://keys.useacorn.app/"
        );
        assert!(
            parse_keyserver_url("http://127.0.0.1:8787")
                .unwrap()
                .is_some()
        );
        assert!(
            parse_keyserver_url("http://localhost:8787")
                .unwrap()
                .is_some()
        );
        assert!(parse_keyserver_url("http://keys.useacorn.app").is_err());
        assert!(parse_keyserver_url("ftp://keys.useacorn.app").is_err());
        assert!(parse_keyserver_url("").unwrap().is_none());
        assert!(parse_keyserver_url("off").unwrap().is_none());
    }

    #[test]
    fn endpoints_keep_a_base_path() {
        let keyserver = Keyserver::new(
            reqwest::Url::parse("https://example.test/keys/").unwrap(),
            None,
            "0.0.0".into(),
        );
        assert_eq!(
            keyserver.endpoint("/v1/me").as_str(),
            "https://example.test/keys/v1/me"
        );
    }

    #[test]
    fn surfaces_key_server_messages_only() {
        let body = r#"{"error":{"code":"quota_exceeded","message":"You've used today's included Acorn AI."}}"#;
        assert_eq!(
            keyserver_error_message(body).as_deref(),
            Some("You've used today's included Acorn AI.")
        );
        assert_eq!(
            error_message(402, body),
            "You've used today's included Acorn AI."
        );
        assert_eq!(
            keyserver_error_message(r#"{"error":"invalid_grant"}"#),
            None
        );
        assert_eq!(keyserver_error_message("not json"), None);
        assert!(error_message(503, "").contains("Try again"));
    }

    #[test]
    fn credential_round_trips_with_private_permissions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join(CREDENTIAL_FILE);
        let credential = InstallCredential {
            install_id: "abc".into(),
            token: "acn1.abc.sig".into(),
        };
        write_credential(&path, &credential).unwrap();
        assert_eq!(read_credential(&path), Some(credential));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }
}
