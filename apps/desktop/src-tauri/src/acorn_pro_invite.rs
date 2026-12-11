use serde::Deserialize;

use crate::acorn_keyserver;

#[derive(Debug, Deserialize)]
struct RedeemResponse {
    status: String,
}

/// Returns `ok`, `used`, or `invalid`. The key server owns the code list and
/// marks a code redeemed atomically, so two installs can't both claim it.
#[tauri::command]
#[specta::specta]
pub async fn acorn_consume_pro_invite(hash: String) -> Result<String, String> {
    let hash =
        normalize_invite_hash(&hash).ok_or_else(|| "That invite doesn’t work.".to_string())?;
    let response: RedeemResponse = acorn_keyserver::get()?
        .post_json(
            "/v1/pro/invites/redeem",
            &serde_json::json!({ "hash": hash }),
        )
        .await?;
    match response.status.as_str() {
        "ok" | "used" | "invalid" => Ok(response.status),
        _ => Err("That invite doesn’t work.".into()),
    }
}

fn normalize_invite_hash(hash: &str) -> Option<String> {
    let hash = hash.trim().to_ascii_lowercase();
    (hash.len() == 64 && hash.chars().all(|ch| ch.is_ascii_hexdigit())).then_some(hash)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_sha256_hex() {
        let hash = "A".repeat(64);
        assert_eq!(
            normalize_invite_hash(&format!(" {hash} ")),
            Some("a".repeat(64))
        );
        assert_eq!(normalize_invite_hash("abc"), None);
        assert_eq!(normalize_invite_hash(&"g".repeat(64)), None);
    }
}
