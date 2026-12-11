//! Liaison France IDE : requêtes HTTPS vers l'ordinateur (tunnel FS-CLI) ou le service de découverte ntfy.sh,
//! et coffre sécurisé de l'association mémorisée.
//!
//! Les requêtes passent par Rust : pas d'en-tête `Origin` (le serveur FS-CLI refuse toute origine inconnue),
//! pas de CORS, pas de redirection suivie, taille de réponse bornée.
use reqwest::{redirect::Policy, Method, Url};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri_plugin_secure_keystore::{ItemKey, SecureKeystoreExt, SetItemRequest};

const VAULT_KEY: &str = "france-ide-link";
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const MAX_REQUEST_BYTES: usize = 4 * 1024 * 1024;
const MAX_VAULT_BYTES: usize = 16384;
const RELAY_HOST: &str = "ntfy.sh";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdeRequest {
    url: String,
    method: String,
    token: Option<String>,
    body: Option<String>,
    timeout_ms: Option<u64>,
}

#[derive(Serialize)]
pub struct IdeResponse {
    status: u16,
    body: String,
}

fn is_public_domain(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    if lower.len() > 253 || !lower.contains('.') {
        return false;
    }
    let blocked = [
        ".localhost",
        ".local",
        ".localdomain",
        ".internal",
        ".lan",
        ".home",
        ".invalid",
        ".test",
    ];
    if blocked.iter().any(|suffix| lower.ends_with(suffix)) {
        return false;
    }
    let labels: Vec<&str> = lower.split('.').collect();
    let valid_label = |label: &&str| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    // Le dernier segment doit commencer par une lettre : pas d'adresse IP écrite avec des points.
    labels.iter().all(valid_label)
        && labels
            .last()
            .map(|tld| tld.as_bytes()[0].is_ascii_alphabetic())
            .unwrap_or(false)
}

/// Adresse autorisée : HTTPS, nom de domaine public, sans port ni identifiants.
pub(crate) fn checked_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| "Adresse invalide.".to_string())?;
    // `domain()` est vide pour une adresse IP : seules les adresses à nom de domaine passent.
    let domain = match url.domain() {
        Some(domain) => domain.to_string(),
        None => return Err("Adresse non autorisée.".into()),
    };
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !is_public_domain(&domain)
    {
        return Err("Adresse non autorisée.".into());
    }
    // Le service de découverte n'est joignable qu'en lecture de son canal d'annonces.
    if domain == RELAY_HOST && !url.path().starts_with("/frst-ide-") {
        return Err("Adresse non autorisée.".into());
    }
    Ok(url)
}

/// Message affiché quand la requête n'aboutit pas : la cause réelle (DNS, certificat, refus, délai) remplace
/// le texte générique, sans jamais inclure l'adresse ni le jeton.
fn network_failure(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        return "L’ordinateur ne répond pas (délai dépassé). Vérifie que l’IDE est ouvert et qu’IDE Link est actif, puis scanne un nouveau QR code.".into();
    }
    let mut cause = String::new();
    let mut source = std::error::Error::source(error);
    while let Some(inner) = source {
        cause = inner.to_string();
        source = inner.source();
    }
    let cause: String = cause.chars().take(160).collect();
    if cause.is_empty() {
        "Connexion à l’ordinateur impossible.".into()
    } else {
        format!("Connexion à l’ordinateur impossible ({cause}).")
    }
}

fn token_is_valid(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 256
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[tauri::command]
pub async fn ide_link_request(request: IdeRequest) -> Result<IdeResponse, String> {
    let url = checked_url(&request.url)?;
    let method = match request.method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        _ => return Err("Méthode non autorisée.".into()),
    };
    if request.body.as_ref().map_or(0, String::len) > MAX_REQUEST_BYTES {
        return Err("Requête trop volumineuse.".into());
    }
    let timeout = Duration::from_millis(request.timeout_ms.unwrap_or(15000).clamp(1000, 30000));
    let client = reqwest::Client::builder()
        .redirect(Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|_| "Connexion à l’ordinateur impossible.".to_string())?;
    let mut builder = client.request(method, url);
    if let Some(token) = request.token.as_deref().filter(|token| !token.is_empty()) {
        if !token_is_valid(token) {
            return Err("Jeton invalide.".into());
        }
        builder = builder.bearer_auth(token);
    }
    if let Some(body) = request.body {
        builder = builder
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body);
    }
    let mut response = builder
        .send()
        .await
        .map_err(|error| network_failure(&error))?;
    let status = response.status().as_u16();
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Connexion à l’ordinateur interrompue.".to_string())?
    {
        if bytes.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err("Réponse de l’ordinateur trop volumineuse.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(IdeResponse {
        status,
        body: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

#[tauri::command]
pub async fn ide_link_vault_read(app: tauri::AppHandle) -> Result<Option<String>, String> {
    app.secure_keystore()
        .get_item(ItemKey {
            key: VAULT_KEY.into(),
        })
        .map(|result| result.value)
        .map_err(|_| "Stockage sécurisé indisponible.".into())
}

#[tauri::command]
pub async fn ide_link_vault_write(app: tauri::AppHandle, value: String) -> Result<(), String> {
    if value.is_empty() || value.len() > MAX_VAULT_BYTES {
        return Err("Association invalide.".into());
    }
    app.secure_keystore()
        .set_item(SetItemRequest {
            key: VAULT_KEY.into(),
            value,
        })
        .map_err(|_| "Écriture de l’association impossible.".into())
}

#[tauri::command]
pub async fn ide_link_vault_delete(app: tauri::AppHandle) -> Result<(), String> {
    app.secure_keystore()
        .delete_item(ItemKey {
            key: VAULT_KEY.into(),
        })
        .map_err(|_| "Suppression de l’association impossible.".into())
}

#[cfg(test)]
mod tests {
    use super::checked_url;

    #[test]
    fn accepts_a_public_https_tunnel() {
        assert!(checked_url("https://exemple-demo.trycloudflare.com/api/state").is_ok());
        assert!(checked_url("https://ntfy.sh/frst-ide-abc/json?poll=1&since=1h").is_ok());
    }

    #[test]
    fn refuses_local_insecure_and_decorated_addresses() {
        for url in [
            "http://exemple.trycloudflare.com/",
            "https://127.0.0.1/",
            "https://192.168.1.10/",
            "https://[::1]/",
            "https://localhost/",
            "https://pc.local/",
            "https://exemple.trycloudflare.com:8443/",
            "https://user:pass@exemple.trycloudflare.com/",
            "https://ntfy.sh/autre-canal",
            "https://sans-point/",
            "ftp://exemple.trycloudflare.com/",
        ] {
            assert!(checked_url(url).is_err(), "{url} devrait être refusée");
        }
    }
}
