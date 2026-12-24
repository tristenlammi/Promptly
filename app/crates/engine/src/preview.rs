//! Doors onto the person's dev servers, for the Preview panel.
//!
//! A page the panel frames comes from another origin than the app, so the app cannot look
//! inside it: it could not offer to pick an element of it. So the panel frames the page
//! through a door the engine opens for that dev server: a port of its own on this computer
//! that hands every request on, adds the app's picker script to each page, and leaves out the
//! headers that forbid framing, and lets the page keep its cookies there (see [`framed_cookie`]).
//! The page stays on an origin of its own, apart from the app's.
//!
//! Only a dev server on this computer can be reached this way (`localhost` or `127.0.0.1`
//! over http), and the door itself listens on 127.0.0.1 only and answers only requests that
//! name this computer as their host.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use futures::{SinkExt, StreamExt};
use pp_protocol::ApiError;
use tokio_tungstenite::tungstenite;

use crate::auth::host_allowed;

/// The most doors kept open; the one used longest ago is closed for a new one.
const MAX_DOORS: usize = 12;
/// The largest page the picker is added to; a larger one is handed on as it is.
const MAX_PAGE: usize = 16 * 1024 * 1024;
/// Where a page finds the picker. No dev server has a path like it.
pub const PICKER_PATH: &str = "/__promptly_picker__.js";
const PICKER: &str = include_str!("preview_picker.js");
const UPSTREAM_WAIT: Duration = Duration::from_secs(60);

struct Door {
    port: u16,
    used: Instant,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Door {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Default)]
pub struct Previews {
    /// By the dev server's origin (`http://localhost:5173`).
    doors: Mutex<HashMap<String, Door>>,
}

/// What one door hands requests on to.
struct Target {
    /// `http://localhost:5173`
    origin: String,
    /// `localhost:5173`
    authority: String,
    client: reqwest::Client,
}

/// The parts of an address the panel may show: its origin, its host and port, and the rest.
fn local_address(url: &str) -> Result<(String, String, String), ApiError> {
    let refuse = || {
        ApiError::invalid(
            "Only addresses on this computer can be shown: http://localhost or \
             http://127.0.0.1, with the port of your dev server.",
        )
    };
    let u = reqwest::Url::parse(url.trim()).map_err(|_| refuse())?;
    let host = u.host_str().unwrap_or("");
    if u.scheme() != "http"
        || !matches!(host, "localhost" | "127.0.0.1")
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err(refuse());
    }
    let port = u.port().unwrap_or(80);
    if port == 0 {
        return Err(refuse());
    }
    let authority = format!("{host}:{port}");
    let mut rest = u.path().to_owned();
    if let Some(q) = u.query() {
        rest.push('?');
        rest.push_str(q);
    }
    if let Some(f) = u.fragment() {
        rest.push('#');
        rest.push_str(f);
    }
    Ok((format!("http://{authority}"), authority, rest))
}

impl Previews {
    /// The address of `url` through its dev server's door, and the door's origin. The door
    /// is opened if there is none yet.
    pub async fn open(&self, url: &str) -> Result<(String, String), ApiError> {
        let (origin, authority, rest) = local_address(url)?;
        let known = {
            let mut doors = self.doors.lock().unwrap_or_else(PoisonError::into_inner);
            // A door is not a dev server: a door onto a door would never end.
            let target_port = authority
                .rsplit(':')
                .next()
                .and_then(|p| p.parse::<u16>().ok());
            if doors.values().any(|d| Some(d.port) == target_port) {
                return Err(ApiError::invalid(
                    "That is the address the preview itself uses. Use your dev server's port.",
                ));
            }
            doors.get_mut(&origin).map(|d| {
                d.used = Instant::now();
                d.port
            })
        };
        let port = match known {
            Some(port) => port,
            None => {
                let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                    .await
                    .map_err(|e| {
                        ApiError::internal(format!("The preview could not open a port: {e}"))
                    })?;
                let port = listener
                    .local_addr()
                    .map_err(|e| ApiError::internal(e.to_string()))?
                    .port();
                let client = reqwest::Client::builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .no_proxy()
                    .build()
                    .map_err(|e| ApiError::internal(e.to_string()))?;
                let target = Arc::new(Target {
                    origin: origin.clone(),
                    authority,
                    client,
                });
                let app = axum::Router::new().fallback(serve).with_state(target);
                let task = tokio::spawn(async move {
                    if let Err(e) = axum::serve(listener, app).await {
                        tracing::warn!("a preview door stopped: {e}");
                    }
                });
                let mut doors = self.doors.lock().unwrap_or_else(PoisonError::into_inner);
                if doors.len() >= MAX_DOORS {
                    let oldest = doors
                        .iter()
                        .min_by_key(|(_, d)| d.used)
                        .map(|(k, _)| k.clone());
                    if let Some(k) = oldest {
                        doors.remove(&k);
                    }
                }
                doors.insert(
                    origin,
                    Door {
                        port,
                        used: Instant::now(),
                        task,
                    },
                );
                port
            }
        };
        let door = format!("http://127.0.0.1:{port}");
        Ok((format!("{door}{rest}"), door))
    }
}

/// Headers that belong to one connection, not to the message, and are not handed on.
fn hop_by_hop(name: &HeaderName) -> bool {
    matches!(
        name.as_str(),
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "proxy-connection"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
    )
}

/// The door's own address in a header's value, put back to the dev server's.
fn to_target(value: &HeaderValue, door: &str, target: &Target) -> Option<HeaderValue> {
    let s = value.to_str().ok()?;
    for name in ["127.0.0.1", "localhost"] {
        let own = format!("http://{name}:{door}");
        if let Some(rest) = s.strip_prefix(&own) {
            return HeaderValue::from_str(&format!("{}{rest}", target.origin)).ok();
        }
    }
    None
}

async fn serve(
    State(target): State<Arc<Target>>,
    ws: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
    request: Request,
) -> Response {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    if !host_allowed(host.as_deref()) {
        return (
            StatusCode::MISDIRECTED_REQUEST,
            "The preview only answers requests for 127.0.0.1 or localhost.",
        )
            .into_response();
    }
    if request.uri().path() == PICKER_PATH {
        return (
            [
                (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            PICKER,
        )
            .into_response();
    }
    let door_port = host
        .as_deref()
        .and_then(|h| h.rsplit(':').next())
        .unwrap_or("")
        .to_owned();
    let rest = request
        .uri()
        .path_and_query()
        .map(|p| p.as_str().to_owned())
        .unwrap_or_else(|| "/".into());
    if let Ok(ws) = ws {
        // A browser lets any site open a socket to this computer, and the door speaks to the
        // dev server in the dev server's own name: only the page behind this door may.
        if !from_this_door(request.headers().get(header::ORIGIN), &door_port) {
            return (
                StatusCode::FORBIDDEN,
                "Only the page in the preview may open this socket.",
            )
                .into_response();
        }
        return socket(ws, &target, &rest, request.headers());
    }

    let mut headers = HeaderMap::new();
    for (name, value) in request.headers() {
        if hop_by_hop(name)
            || matches!(
                *name,
                header::HOST | header::CONTENT_LENGTH | header::ACCEPT_ENCODING
            )
        {
            continue;
        }
        let value = if matches!(*name, header::ORIGIN | header::REFERER) {
            to_target(value, &door_port, &target).unwrap_or_else(|| value.clone())
        } else {
            value.clone()
        };
        headers.append(name.clone(), value);
    }
    // The page may get the picker added, so it must come as it is, not packed.
    headers.insert(
        header::ACCEPT_ENCODING,
        HeaderValue::from_static("identity"),
    );
    let method = request.method().clone();
    let has_body = request.headers().contains_key(header::CONTENT_LENGTH)
        || request.headers().contains_key(header::TRANSFER_ENCODING);
    let mut ask = target
        .client
        .request(method, format!("{}{rest}", target.origin))
        .headers(headers)
        .timeout(UPSTREAM_WAIT);
    if has_body {
        ask = ask.body(reqwest::Body::wrap_stream(
            request.into_body().into_data_stream(),
        ));
    }
    let answer = match ask.send().await {
        Ok(a) => a,
        Err(e) => {
            tracing::debug!("preview: {} did not answer: {e}", target.authority);
            return (
                StatusCode::BAD_GATEWAY,
                [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                format!(
                    "<!doctype html><meta charset=utf-8><body style=\"font:14px system-ui;padding:24px\">\
                     Nothing is answering at {} right now. Start your dev server, then reload.",
                    target.authority
                ),
            )
                .into_response();
        }
    };

    let status = answer.status();
    let mut out = HeaderMap::new();
    for (name, value) in answer.headers() {
        if hop_by_hop(name)
            || *name == header::CONTENT_LENGTH
            // These say who may frame the page and what it may load: the door frames it for
            // the app, with the app's picker.
            || *name == header::CONTENT_SECURITY_POLICY
            || *name == header::CONTENT_SECURITY_POLICY_REPORT_ONLY
            || *name == header::X_FRAME_OPTIONS
        {
            continue;
        }
        if *name == header::LOCATION {
            // A redirect to the dev server's own address stays behind the door.
            let here = value
                .to_str()
                .ok()
                .and_then(|v| v.strip_prefix(target.origin.as_str()))
                .map(|rest| if rest.is_empty() { "/" } else { rest }.to_owned());
            if let Some(v) = here.and_then(|h| HeaderValue::from_str(&h).ok()) {
                out.insert(header::LOCATION, v);
                continue;
            }
        }
        if *name == header::SET_COOKIE {
            out.append(name.clone(), framed_cookie(value));
            continue;
        }
        out.append(name.clone(), value.clone());
    }
    let is_page = answer
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|t| t.trim_start().to_ascii_lowercase().starts_with("text/html"));
    let small = answer.content_length().is_none_or(|n| n <= MAX_PAGE as u64);
    let body = if is_page && small {
        match answer.bytes().await {
            Ok(page) => Body::from(with_picker(&page)),
            Err(e) => {
                return (
                    StatusCode::BAD_GATEWAY,
                    format!("The page stopped arriving: {e}"),
                )
                    .into_response()
            }
        }
    } else {
        Body::from_stream(answer.bytes_stream())
    };
    let mut response = Response::new(body);
    *response.status_mut() = status;
    *response.headers_mut() = out;
    response
}

/// A cookie the dev server sets, worded so that the browser keeps it. The page is framed by the
/// app, which is another site to the browser: there it drops every cookie that is not marked
/// as meant for that, `SameSite=Strict` and `Lax` ones among them, and signing in to the app
/// being built would never last. `Secure` goes with it; browsers take it from this computer
/// over plain http. The picker's script does the same for cookies the page sets itself.
fn framed_cookie(value: &HeaderValue) -> HeaderValue {
    let Ok(cookie) = value.to_str() else {
        return value.clone();
    };
    let mut parts = cookie.split(';').map(str::trim);
    let mut out = parts.next().unwrap_or_default().to_owned();
    for part in parts.filter(|p| !p.is_empty()) {
        let name = part.split('=').next().unwrap_or_default().trim();
        // The door has a host of its own, so a named domain would not be this one.
        if ["samesite", "secure", "partitioned", "domain"]
            .iter()
            .any(|n| name.eq_ignore_ascii_case(n))
        {
            continue;
        }
        out.push_str("; ");
        out.push_str(part);
    }
    out.push_str("; SameSite=None; Secure; Partitioned");
    HeaderValue::from_str(&out).unwrap_or_else(|_| value.clone())
}

/// The page with the picker's script as the first thing in its head.
fn with_picker(page: &[u8]) -> Vec<u8> {
    let tag = format!("<script src=\"{PICKER_PATH}\"></script>");
    let lower: Vec<u8> = page
        .iter()
        .take(64 * 1024)
        .map(u8::to_ascii_lowercase)
        .collect();
    let after = |open: &[u8]| -> Option<usize> {
        let at = lower.windows(open.len()).position(|w| w == open)?;
        // `<head>` or `<head ...>`, not `<header>`.
        let next = *lower.get(at + open.len())?;
        if next != b'>' && !next.is_ascii_whitespace() {
            return None;
        }
        lower[at..]
            .iter()
            .position(|b| *b == b'>')
            .map(|i| at + i + 1)
    };
    let at = after(b"<head").or_else(|| after(b"<html")).unwrap_or(0);
    let mut out = Vec::with_capacity(page.len() + tag.len());
    out.extend_from_slice(&page[..at]);
    out.extend_from_slice(tag.as_bytes());
    out.extend_from_slice(&page[at..]);
    out
}

/// Whether a request's `Origin` is the page behind the door at `port`. One without an origin
/// is not from a page in a browser.
fn from_this_door(origin: Option<&HeaderValue>, port: &str) -> bool {
    let Some(origin) = origin else {
        return true;
    };
    origin.to_str().is_ok_and(|o| {
        ["127.0.0.1", "localhost", "[::1]"]
            .iter()
            .any(|host| o == format!("http://{host}:{port}"))
    })
}

/// A socket of the page (hot reload) joined to the dev server's.
fn socket(ws: WebSocketUpgrade, target: &Arc<Target>, rest: &str, headers: &HeaderMap) -> Response {
    let wanted: Vec<String> = headers
        .get(header::SEC_WEBSOCKET_PROTOCOL)
        .and_then(|v| v.to_str().ok())
        .map(|v| {
            v.split(',')
                .map(|p| p.trim().to_owned())
                .filter(|p| !p.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let url = format!("ws://{}{rest}", target.authority);
    let origin = target.origin.clone();
    let cookie = headers.get(header::COOKIE).cloned();
    let ws = if wanted.is_empty() {
        ws
    } else {
        ws.protocols(wanted.clone())
    };
    ws.on_upgrade(move |page| async move {
        use tungstenite::client::IntoClientRequest;
        let Ok(mut ask) = url.as_str().into_client_request() else {
            return;
        };
        if let Ok(v) = HeaderValue::from_str(&origin) {
            ask.headers_mut().insert(header::ORIGIN, v);
        }
        if let Some(v) = wanted.first().and_then(|p| HeaderValue::from_str(p).ok()) {
            ask.headers_mut().insert(header::SEC_WEBSOCKET_PROTOCOL, v);
        }
        if let Some(c) = cookie {
            ask.headers_mut().insert(header::COOKIE, c);
        }
        match tokio_tungstenite::connect_async(ask).await {
            Ok((server, _)) => join(page, server).await,
            Err(e) => tracing::debug!("preview: the dev server's socket did not open: {e}"),
        }
    })
}

async fn join<S>(page: WebSocket, server: tokio_tungstenite::WebSocketStream<S>)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    use tungstenite::Message as Theirs;
    let (mut page_tx, mut page_rx) = page.split();
    let (mut server_tx, mut server_rx) = server.split();
    let up = async {
        while let Some(Ok(m)) = page_rx.next().await {
            let m = match m {
                Message::Text(t) => Theirs::Text(t.as_str().into()),
                Message::Binary(b) => Theirs::Binary(b),
                Message::Ping(b) => Theirs::Ping(b),
                Message::Pong(b) => Theirs::Pong(b),
                Message::Close(_) => break,
            };
            if server_tx.send(m).await.is_err() {
                break;
            }
        }
        let _ = server_tx.close().await;
    };
    let down = async {
        while let Some(Ok(m)) = server_rx.next().await {
            let m = match m {
                Theirs::Text(t) => Message::Text(t.as_str().into()),
                Theirs::Binary(b) => Message::Binary(b),
                Theirs::Ping(b) => Message::Ping(b),
                Theirs::Pong(b) => Message::Pong(b),
                Theirs::Close(_) => break,
                Theirs::Frame(_) => continue,
            };
            if page_tx.send(m).await.is_err() {
                break;
            }
        }
        let _ = page_tx.close().await;
    };
    // Either side closing ends both.
    tokio::select! {
        _ = up => {}
        _ = down => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_page_behind_the_door_opens_its_sockets() {
        let from = |o: &'static str| from_this_door(Some(&HeaderValue::from_static(o)), "4100");
        assert!(from("http://127.0.0.1:4100"));
        assert!(from("http://localhost:4100"));
        assert!(from_this_door(None, "4100"));
        for other in [
            "https://evil.example",
            "http://127.0.0.1:4101",
            "null",
            "http://localhost:4100.evil.example",
        ] {
            assert!(!from(other), "{other}");
        }
    }

    #[test]
    fn only_this_computers_dev_servers_are_shown() {
        let (origin, authority, rest) =
            local_address("http://localhost:5173/cart?x=1#top").unwrap();
        assert_eq!(origin, "http://localhost:5173");
        assert_eq!(authority, "localhost:5173");
        assert_eq!(rest, "/cart?x=1#top");
        assert!(local_address("http://127.0.0.1:3000").is_ok());
        for bad in [
            "https://localhost:5173",
            "http://example.com:5173",
            "http://user:pw@localhost:5173",
            "http://localhost.evil.test:5173",
            "http://[::1]:5173",
            "file:///etc/passwd",
            "nonsense",
        ] {
            assert!(local_address(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_cookie_is_worded_so_that_a_framed_page_keeps_it() {
        let said = |c: &str| {
            framed_cookie(&HeaderValue::from_str(c).unwrap())
                .to_str()
                .unwrap()
                .to_owned()
        };
        assert_eq!(
            said("session=a=b; Path=/; Max-Age=1800; HttpOnly; SameSite=Strict"),
            "session=a=b; Path=/; Max-Age=1800; HttpOnly; SameSite=None; Secure; Partitioned"
        );
        assert_eq!(
            said("secure=1; domain=localhost; SECURE; samesite=lax;"),
            "secure=1; SameSite=None; Secure; Partitioned"
        );
        assert_eq!(said("a=1"), "a=1; SameSite=None; Secure; Partitioned");
    }

    #[test]
    fn the_picker_goes_first_in_the_head() {
        let tag = format!("<script src=\"{PICKER_PATH}\"></script>");
        let page = with_picker(
            b"<!doctype html><HTML lang=en><Head><title>x</title></head><header>h</header>",
        );
        assert_eq!(
            String::from_utf8(page).unwrap(),
            format!(
                "<!doctype html><HTML lang=en><Head>{tag}<title>x</title></head><header>h</header>"
            )
        );
        let no_head = with_picker(b"<html><body><header>h</header></body></html>");
        assert_eq!(
            String::from_utf8(no_head).unwrap(),
            format!("<html>{tag}<body><header>h</header></body></html>")
        );
        let bare = with_picker(b"<p>hi</p>");
        assert_eq!(String::from_utf8(bare).unwrap(), format!("{tag}<p>hi</p>"));
    }
}
