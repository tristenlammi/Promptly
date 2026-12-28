//! Signing in to a connector on its own site, in the browser (OAuth 2.1 as MCP asks for it:
//! the server says who signs people in, the app introduces itself there, and the browser
//! comes back to this computer with a code only the app can use).

use std::time::{Duration, Instant};

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::client::{http, is_here, Trouble};
use crate::util::{now_ms, random_token};

/// Where the browser comes back to, on the engine's own port.
pub const BACK: &str = "/plugins/signed-in";
/// How long a person has to sign in.
pub const PATIENCE: Duration = Duration::from_secs(15 * 60);
const WAIT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Token {
    pub access: String,
    #[serde(default)]
    pub refresh: Option<String>,
    #[serde(default)]
    until: Option<i64>,
    door: Door,
}

/// Where codes and tokens are changed for tokens, and who the app is there.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Door {
    url: String,
    client: String,
    #[serde(default)]
    secret: Option<String>,
    /// The secret goes in a header, not in the form.
    #[serde(default)]
    basic: bool,
    resource: String,
}

/// A sign-in that was begun.
#[derive(Debug, Clone)]
pub struct Begun {
    pub plugin: String,
    pub at: Instant,
    door: Door,
    issuer: String,
    verifier: String,
    back: String,
}

fn said(words: impl Into<String>) -> Trouble {
    Trouble::Said(words.into())
}

/// Somewhere a secret may be sent: never in the clear, but for a server on this computer.
fn safe(url: &str, server: &str) -> Result<Url, Trouble> {
    let u = Url::parse(url).map_err(|_| said("It names a sign-in page that is no address."))?;
    if u.scheme() == "https" || (u.scheme() == "http" && is_here(server) && is_here(url)) {
        Ok(u)
    } else {
        Err(said(
            "Its sign-in is not on a secure address, so it is not used.",
        ))
    }
}

fn words_of(v: &Value, key: &str) -> Vec<String> {
    v[key]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| s.as_str().map(str::to_owned))
        .collect()
}

/// `name="value"` in what a server says with its 401.
fn param(header: &str, name: &str) -> Option<String> {
    let mut rest = header;
    while let Some(at) = rest.find(name) {
        let before = rest[..at].chars().last();
        let after = &rest[at + name.len()..];
        if before.is_none_or(|c| c == ' ' || c == ',') {
            if let Some(v) = after.strip_prefix('=') {
                return Some(match v.strip_prefix('"') {
                    Some(q) => q.split('"').next().unwrap_or("").to_owned(),
                    None => v.split([',', ' ']).next().unwrap_or("").to_owned(),
                });
            }
        }
        rest = after;
    }
    None
}

async fn get(url: &str) -> Option<Value> {
    let r = http(url, 3)
        .ok()?
        .get(url)
        .header("accept", "application/json")
        .timeout(WAIT)
        .send()
        .await
        .ok()?;
    if !r.status().is_success() {
        return None;
    }
    serde_json::from_slice(&r.bytes().await.ok()?).ok()
}

fn origin(u: &Url) -> String {
    u.origin().ascii_serialization()
}

/// The addresses a server's own description is looked for at, the likeliest first.
fn described_at(server: &Url, hinted: Option<&str>) -> Vec<String> {
    let base = format!("{}/.well-known/oauth-protected-resource", origin(server));
    let path = server.path().trim_end_matches('/');
    let mut all: Vec<String> = hinted.map(str::to_owned).into_iter().collect();
    if !path.is_empty() {
        all.push(format!("{base}{path}"));
    }
    all.push(base);
    all
}

fn issuer_at(issuer: &Url) -> Vec<String> {
    let (o, path) = (origin(issuer), issuer.path().trim_end_matches('/'));
    let mut all = vec![
        format!("{o}/.well-known/oauth-authorization-server{path}"),
        format!("{o}/.well-known/openid-configuration{path}"),
    ];
    if !path.is_empty() {
        all.push(format!("{o}{path}/.well-known/openid-configuration"));
    }
    all
}

/// `a=b&c=d`, each part encoded.
fn form(pairs: &[(&str, &str)]) -> String {
    let mut u = Url::parse("http://x/").expect("an address of the app's own");
    u.query_pairs_mut().extend_pairs(pairs);
    u.query().unwrap_or("").to_owned()
}

fn encoded(s: &str) -> String {
    form(&[("a", s)])[2..].to_owned()
}

/// Finds out who signs people in, introduces the app, and answers the page to open with what
/// is to be remembered until the browser comes back, by its state.
pub async fn begin(
    plugin: &str,
    server: &str,
    challenge: Option<&str>,
    port: u16,
) -> Result<(String, String, Begun), Trouble> {
    let at = Url::parse(server).map_err(|_| said("Its address can't be read."))?;
    let hinted = challenge.and_then(|c| param(c, "resource_metadata"));
    let mut about = Value::Null;
    for url in described_at(&at, hinted.as_deref()) {
        if safe(&url, server).is_err() {
            continue;
        }
        if let Some(v) = get(&url).await.filter(Value::is_object) {
            about = v;
            break;
        }
    }
    // A description of some other server is not this one's.
    let resource = match about["resource"].as_str().map(|r| (r, Url::parse(r))) {
        None => server.to_owned(),
        Some((r, Ok(u))) if u.origin() == at.origin() => r.to_owned(),
        Some(_) => {
            return Err(said(
                "It describes itself as another server, so it is not trusted.",
            ))
        }
    };
    let issuer = words_of(&about, "authorization_servers")
        .into_iter()
        .next()
        .unwrap_or_else(|| origin(&at));
    let mut who = Value::Null;
    for url in issuer_at(&safe(&issuer, server)?) {
        if let Some(v) = get(&url).await.filter(|v| v["token_endpoint"].is_string()) {
            who = v;
            break;
        }
    }
    let end = |key: &str| who[key].as_str().map(str::to_owned);
    let (Some(page), Some(token)) = (end("authorization_endpoint"), end("token_endpoint")) else {
        return Err(said(
            "It wants a sign-in, but does not say where. It may want a key instead.",
        ));
    };
    let mut page = safe(&page, server)?;
    safe(&token, server)?;
    let ways = words_of(&who, "code_challenge_methods_supported");
    if !ways.is_empty() && !ways.iter().any(|w| w == "S256") {
        return Err(said("Its sign-in lacks a protection the app needs."));
    }
    let Some(introduce) = end("registration_endpoint") else {
        return Err(said(
            "It only lets in apps its maker has approved. If it takes a key, add it as your own plugin with the key.",
        ));
    };
    safe(&introduce, server)?;
    let back = format!("http://127.0.0.1:{port}{BACK}");
    let taken = words_of(&who, "token_endpoint_auth_methods_supported");
    let has = |m: &str| taken.iter().any(|t| t == m);
    let way = if taken.is_empty() || has("none") {
        "none"
    } else if has("client_secret_post") {
        "client_secret_post"
    } else {
        "client_secret_basic"
    };
    let r = http(&introduce, 0)?
        .post(&introduce)
        .timeout(WAIT)
        .header("content-type", "application/json")
        .header("accept", "application/json")
        .body(
            json!({
                "client_name": "Promptly",
                "redirect_uris": [back],
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
                "token_endpoint_auth_method": way,
            })
            .to_string(),
        )
        .send()
        .await
        .map_err(|_| said("Its sign-in could not be reached."))?;
    let ok = r.status().is_success();
    let me: Value =
        serde_json::from_slice(&r.bytes().await.unwrap_or_default()).unwrap_or_default();
    let Some(client) = me["client_id"].as_str().filter(|_| ok) else {
        return Err(said(
            "Its sign-in did not accept the app. Its maker may only let in apps it has approved.",
        ));
    };
    let secret = me["client_secret"].as_str().map(str::to_owned);
    let way = me["token_endpoint_auth_method"].as_str().unwrap_or(way);
    let (state, verifier) = (random_token(), random_token());
    let mut scope = challenge
        .and_then(|c| param(c, "scope"))
        .unwrap_or_else(|| words_of(&about, "scopes_supported").join(" "));
    // Without it some let the person in for an hour only.
    let lasting = "offline_access";
    if !scope.is_empty()
        && !scope.split(' ').any(|s| s == lasting)
        && words_of(&who, "scopes_supported")
            .iter()
            .any(|s| s == lasting)
    {
        scope.push(' ');
        scope.push_str(lasting);
    }
    {
        let mut q = page.query_pairs_mut();
        q.append_pair("response_type", "code")
            .append_pair("client_id", client)
            .append_pair("redirect_uri", &back)
            .append_pair("state", &state)
            .append_pair(
                "code_challenge",
                &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
            )
            .append_pair("code_challenge_method", "S256")
            .append_pair("resource", &resource);
        if !scope.is_empty() {
            q.append_pair("scope", &scope);
        }
    }
    let begun = Begun {
        plugin: plugin.to_owned(),
        at: Instant::now(),
        door: Door {
            url: token,
            client: client.to_owned(),
            basic: way == "client_secret_basic" && secret.is_some(),
            secret,
            resource,
        },
        issuer: who["issuer"].as_str().unwrap_or(&issuer).to_owned(),
        verifier,
        back,
    };
    Ok((page.to_string(), state, begun))
}

impl Begun {
    /// Whether an answer that names who it is from is from who was asked.
    pub fn from(&self, issuer: Option<&str>) -> bool {
        let bare = |s: &str| s.trim_end_matches('/').to_owned();
        issuer.is_none_or(|i| bare(i) == bare(&self.issuer))
    }

    /// The code the browser came back with, for a token.
    pub async fn finish(&self, code: &str) -> Result<Token, Trouble> {
        self.door
            .ask(&[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", &self.back),
                ("code_verifier", &self.verifier),
            ])
            .await
    }
}

impl Door {
    async fn ask(&self, what: &[(&str, &str)]) -> Result<Token, Trouble> {
        let mut pairs = what.to_vec();
        pairs.push(("resource", &self.resource));
        let mut r = http(&self.url, 0)?
            .post(&self.url)
            .timeout(WAIT)
            .header("content-type", "application/x-www-form-urlencoded")
            .header("accept", "application/json");
        match &self.secret {
            Some(s) if self.basic => {
                let both = format!("{}:{}", encoded(&self.client), encoded(s));
                r = r.header("authorization", format!("Basic {}", STANDARD.encode(both)));
            }
            secret => {
                pairs.push(("client_id", &self.client));
                if let Some(s) = secret {
                    pairs.push(("client_secret", s));
                }
            }
        }
        let r = r
            .body(form(&pairs))
            .send()
            .await
            .map_err(|_| said("Its sign-in could not be reached."))?;
        let status = r.status();
        let got: Value =
            serde_json::from_slice(&r.bytes().await.unwrap_or_default()).unwrap_or_default();
        match got["access_token"].as_str().filter(|_| status.is_success()) {
            Some(access) => Ok(Token {
                access: access.to_owned(),
                refresh: got["refresh_token"].as_str().map(str::to_owned),
                until: got["expires_in"].as_i64().map(|s| now_ms() + s * 1000),
                door: self.clone(),
            }),
            // Only a plain no is the end of a sign-in; a server in trouble is asked again later.
            None if status.is_client_error() && status.as_u16() != 429 => {
                Err(Trouble::SignIn(None))
            }
            None => Err(said(
                "Its sign-in did not work just now. Try again in a moment.",
            )),
        }
    }
}

impl Token {
    /// It runs out within a minute.
    pub fn old(&self) -> bool {
        self.until.is_some_and(|u| u - now_ms() < 60_000)
    }

    /// A new one for it. `SignIn` when the person has to sign in again.
    pub async fn renewed(&self) -> Result<Token, Trouble> {
        let Some(refresh) = &self.refresh else {
            return Err(Trouble::SignIn(None));
        };
        let mut new = self
            .door
            .ask(&[("grant_type", "refresh_token"), ("refresh_token", refresh)])
            .await?;
        // One that is not sent again stays good.
        new.refresh = new.refresh.or_else(|| self.refresh.clone());
        Ok(new)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_401_says_is_read() {
        let h = r#"Bearer error="x", resource_metadata="https://a.org/.well-known/y", scope="read write""#;
        assert_eq!(
            param(h, "resource_metadata").as_deref(),
            Some("https://a.org/.well-known/y")
        );
        assert_eq!(param(h, "scope").as_deref(), Some("read write"));
        assert_eq!(
            param("Bearer scope=read, x=1", "scope").as_deref(),
            Some("read")
        );
        assert_eq!(param("Bearer my_scope=\"no\"", "scope"), None);
        assert_eq!(param("Bearer", "scope"), None);
    }

    #[test]
    fn secrets_go_nowhere_in_the_clear() {
        assert!(safe("https://a.org/token", "https://a.org/mcp").is_ok());
        assert!(safe("http://a.org/token", "https://a.org/mcp").is_err());
        assert!(safe("http://127.0.0.1:5/token", "https://a.org/mcp").is_err());
        assert!(safe("http://127.0.0.1:5/token", "http://localhost:4/mcp").is_ok());
        assert!(safe("javascript:alert(1)", "http://localhost:4/mcp").is_err());
    }

    #[test]
    fn descriptions_are_looked_for_where_they_belong() {
        let u = |s: &str| Url::parse(s).unwrap();
        assert_eq!(
            described_at(&u("https://a.org/v1/mcp"), None),
            [
                "https://a.org/.well-known/oauth-protected-resource/v1/mcp",
                "https://a.org/.well-known/oauth-protected-resource"
            ]
        );
        assert_eq!(
            issuer_at(&u("https://a.org/x"))[2],
            "https://a.org/x/.well-known/openid-configuration"
        );
        assert_eq!(issuer_at(&u("https://a.org")).len(), 2);
        assert_eq!(encoded("a b&c=d"), "a+b%26c%3Dd");
    }
}
