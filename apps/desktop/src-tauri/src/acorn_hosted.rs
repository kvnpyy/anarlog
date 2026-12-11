use futures_util::StreamExt;
use tauri::ipc::Channel;

use crate::acorn_keyserver;

pub const ACORN_HOSTED_API_KEY: &str = "acorn-hosted";

const AUTH_HEADER_NAMES: &[&str] = &["authorization", "x-api-key", "x-goog-api-key", "api-key"];
const KEYSERVER_LLM_PATH: &str = "/v1/llm/anthropic/v1/messages";
const FORWARDED_REQUEST_HEADERS: &[&str] = &[
    "content-type",
    "accept",
    "anthropic-version",
    "anthropic-beta",
];
const UNREACHABLE_AI_MESSAGE: &str = "Couldn’t reach Acorn’s AI service. Check your internet connection, or add your own API key in Settings → AI.";

#[derive(Clone, serde::Serialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HostedFetchEvent {
    Start {
        status: u16,
        headers: Vec<(String, String)>,
    },
    Chunk {
        data: Vec<u8>,
    },
    End,
}

#[tauri::command]
#[specta::specta]
pub async fn acorn_hosted_fetch(
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    body: Option<Vec<u8>>,
    on_event: Channel<HostedFetchEvent>,
) -> Result<(), String> {
    let prepared = prepare_hosted_fetch(&url, &method, headers, body)?;
    let keyserver = acorn_keyserver::get()?;
    let target = keyserver.endpoint(KEYSERVER_LLM_PATH);

    let response = keyserver
        .send(|client, token| {
            let mut request = client.post(target.clone()).bearer_auth(token);
            for (name, value) in &prepared.headers {
                request = request.header(name, value);
            }
            request.body(prepared.body.clone())
        })
        .await
        .map_err(|error| {
            if error == acorn_keyserver::UNREACHABLE_MESSAGE {
                UNREACHABLE_AI_MESSAGE.to_string()
            } else {
                error
            }
        })?;

    on_event
        .send(HostedFetchEvent::Start {
            status: response.status().as_u16(),
            headers: response_headers(response.headers()),
        })
        .map_err(|error| error.to_string())?;

    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|_| UNREACHABLE_AI_MESSAGE.to_string())?;
        if on_event
            .send(HostedFetchEvent::Chunk {
                data: bytes.to_vec(),
            })
            .is_err()
        {
            break;
        }
    }
    let _ = on_event.send(HostedFetchEvent::End);
    Ok(())
}

#[derive(Debug)]
struct PreparedHostedFetch {
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

/// The renderer builds a normal Anthropic messages request with the placeholder
/// key; only that endpoint is forwarded to the key server.
fn prepare_hosted_fetch(
    url: &str,
    method: &str,
    headers: Vec<(String, String)>,
    body: Option<Vec<u8>>,
) -> Result<PreparedHostedFetch, String> {
    let parsed = reqwest::Url::parse(url).map_err(|error| error.to_string())?;
    if !method.trim().eq_ignore_ascii_case("POST")
        || parsed.scheme() != "https"
        || parsed.host_str() != Some("api.anthropic.com")
        || parsed.path() != "/v1/messages"
    {
        return Err("Acorn’s included AI only supports Claude messages.".into());
    }
    if !headers_have_placeholder(&headers) {
        return Err("hosted fetch requires the Acorn placeholder key".into());
    }
    let body = body
        .filter(|bytes| !bytes.is_empty())
        .ok_or_else(|| "Acorn’s included AI needs a request body.".to_string())?;
    hosted_model_allowed(&body)?;

    let headers = headers
        .into_iter()
        .filter(|(name, _)| {
            FORWARDED_REQUEST_HEADERS
                .iter()
                .any(|allowed| name.eq_ignore_ascii_case(allowed))
        })
        .collect();
    Ok(PreparedHostedFetch { headers, body })
}

fn headers_have_placeholder(headers: &[(String, String)]) -> bool {
    headers.iter().any(|(name, value)| {
        AUTH_HEADER_NAMES
            .iter()
            .any(|header| name.eq_ignore_ascii_case(header))
            && (value == ACORN_HOSTED_API_KEY || value == &format!("Bearer {ACORN_HOSTED_API_KEY}"))
    })
}

fn hosted_model_allowed(body: &[u8]) -> Result<(), String> {
    let model = serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|value| value.get("model")?.as_str().map(str::to_string));
    match model {
        Some(model) if hosted_model_id_allowed(&model) => Ok(()),
        _ => Err("hosted AI only allows Haiku or Sonnet".into()),
    }
}

fn hosted_model_id_allowed(model: &str) -> bool {
    let normalized = model.to_ascii_lowercase();
    if normalized.contains("opus") {
        return false;
    }
    normalized.contains("haiku") || normalized.contains("sonnet")
}

fn response_headers(headers: &reqwest::header::HeaderMap) -> Vec<(String, String)> {
    headers
        .iter()
        .filter(|(name, _)| !matches!(name.as_str(), "transfer-encoding" | "content-encoding"))
        .filter_map(|(name, value)| {
            Some((name.as_str().to_string(), value.to_str().ok()?.to_string()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOSTED_LLM_URL: &str = "https://api.anthropic.com/v1/messages";

    fn placeholder_headers() -> Vec<(String, String)> {
        vec![
            ("x-api-key".into(), ACORN_HOSTED_API_KEY.into()),
            ("anthropic-version".into(), "2023-06-01".into()),
            (
                "anthropic-beta".into(),
                "interleaved-thinking-2025-05-14".into(),
            ),
            (
                "anthropic-dangerous-direct-browser-access".into(),
                "true".into(),
            ),
            ("content-type".into(), "application/json".into()),
            ("x-stainless-os".into(), "MacOS".into()),
        ]
    }

    #[test]
    fn forwards_only_anthropic_headers_and_never_the_placeholder() {
        let prepared = prepare_hosted_fetch(
            HOSTED_LLM_URL,
            "POST",
            placeholder_headers(),
            Some(br#"{"model":"claude-haiku-4-5","messages":[]}"#.to_vec()),
        )
        .expect("haiku is allowed");
        let names: Vec<&str> = prepared
            .headers
            .iter()
            .map(|(name, _)| name.as_str())
            .collect();
        assert_eq!(
            names,
            ["anthropic-version", "anthropic-beta", "content-type"]
        );
        assert!(
            prepared
                .headers
                .iter()
                .all(|(_, value)| !value.contains(ACORN_HOSTED_API_KEY))
        );
    }

    #[test]
    fn rejects_other_endpoints_and_methods() {
        for (url, method) in [
            ("https://api.openai.com/v1/chat/completions", "POST"),
            ("https://api.anthropic.com/v1/models", "GET"),
            ("https://api.anthropic.com/v1/messages", "GET"),
            ("http://api.anthropic.com/v1/messages", "POST"),
            ("https://evil.example/v1/messages", "POST"),
        ] {
            let error = prepare_hosted_fetch(
                url,
                method,
                placeholder_headers(),
                Some(br#"{"model":"claude-haiku-4-5"}"#.to_vec()),
            )
            .unwrap_err();
            assert!(error.contains("only supports Claude"), "{url} {method}");
        }
    }

    #[test]
    fn rejects_requests_without_placeholder() {
        let error = prepare_hosted_fetch(
            HOSTED_LLM_URL,
            "POST",
            vec![("x-api-key".into(), "sk-user".into())],
            Some(br#"{"model":"claude-haiku-4-5"}"#.to_vec()),
        )
        .unwrap_err();
        assert!(error.contains("placeholder"));
    }

    #[test]
    fn rejects_opus_and_unknown_models() {
        for body in [
            br#"{"model":"claude-opus-4-6","messages":[]}"#.to_vec(),
            br#"{"model":"gpt-4o","messages":[]}"#.to_vec(),
            br#"{"messages":[]}"#.to_vec(),
        ] {
            let error =
                prepare_hosted_fetch(HOSTED_LLM_URL, "POST", placeholder_headers(), Some(body))
                    .unwrap_err();
            assert!(error.contains("Haiku or Sonnet"));
        }
        prepare_hosted_fetch(
            HOSTED_LLM_URL,
            "POST",
            placeholder_headers(),
            Some(br#"{"model":"claude-sonnet-5-5","messages":[]}"#.to_vec()),
        )
        .expect("sonnet is allowed");
    }
}
