//! The socket: a WebSocket at `/ws?token=` on loopback, and the built UI at `/` if there is
//! one.
//!
//! A connection without the right token, or from a web page that is not this computer's, is
//! refused before it is upgraded. On a connection, each request runs on its own task (a
//! slow one never holds up the next) and its answer carries its id; every event goes to
//! every connection; a connection that falls too far behind on events is closed (the UI
//! reconnects and asks again for what it shows).

use std::collections::HashMap;
use std::panic::AssertUnwindSafe;
use std::path::PathBuf;
use std::sync::Arc;
use std::task::Poll;
use std::time::Duration;

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use futures::{FutureExt, SinkExt, StreamExt};
use pp_protocol::{codes, ApiError, RequestFrame, ResponseFrame};
use pp_rpc::{Events, Router};
use serde_json::Value;
use tokio::sync::{broadcast, mpsc, watch};
use tokio::task::{JoinHandle, JoinSet};
use tower_http::services::{ServeDir, ServeFile};

use crate::auth::{host_allowed, origin_allowed, same_secret};

/// The largest frame either way.
pub const MAX_FRAME: usize = 16 * 1024 * 1024;
/// Requests one connection may have running at once.
const MAX_IN_FLIGHT: usize = 256;
/// Frames waiting to be written to one connection.
const OUT_QUEUE: usize = 1024;

/// What every connection shares.
#[derive(Clone)]
pub struct Shared {
    pub token: Arc<str>,
    pub router: Arc<Router>,
    pub events: Events,
}

#[derive(Clone)]
struct AppState {
    shared: Arc<Shared>,
    stop: watch::Receiver<bool>,
    /// One clone per open connection: how [`Handle::finish`] knows they are all gone.
    alive: Arc<()>,
}

impl Handle {
    /// Ends when the engine stops.
    pub fn stopping(&self) -> watch::Receiver<bool> {
        self.stop.subscribe()
    }
}

pub struct Handle {
    stop: watch::Sender<bool>,
    join: JoinHandle<()>,
    alive: Arc<()>,
}

impl Handle {
    /// Stop taking connections and tell the open ones to close.
    pub fn begin_stop(&self) {
        let _ = self.stop.send(true);
    }

    /// Wait (at most `limit`) for the listener and every connection to be gone.
    pub async fn finish(self, limit: Duration) {
        self.begin_stop();
        let deadline = tokio::time::Instant::now() + limit;
        let mut join = self.join;
        if tokio::time::timeout_at(deadline, &mut join).await.is_err() {
            join.abort();
        }
        while Arc::strong_count(&self.alive) > 1 && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

pub fn spawn(
    listener: tokio::net::TcpListener,
    shared: Shared,
    ui_dir: Option<PathBuf>,
    more: axum::Router,
) -> Handle {
    let (stop, stop_rx) = watch::channel(false);
    let alive = Arc::new(());
    let state = AppState {
        shared: Arc::new(shared),
        stop: stop_rx.clone(),
        alive: alive.clone(),
    };
    let mut app = axum::Router::new()
        .route("/ws", get(upgrade))
        .with_state(state)
        .merge(more);
    if let Some(dir) = ui_dir {
        let index = dir.join("index.html");
        app = app.fallback_service(ServeDir::new(&dir).fallback(ServeFile::new(index)));
    }
    let app = app.layer(axum::middleware::from_fn(check_host));
    let mut shutdown = stop_rx;
    let join = tokio::spawn(async move {
        let served = axum::serve(listener, app)
            .with_graceful_shutdown(async move { stopped(&mut shutdown).await })
            .await;
        if let Err(e) = served {
            tracing::error!("the socket stopped: {e}");
        }
    });
    Handle { stop, join, alive }
}

/// Every request, the socket and the UI's files alike, must name this computer as its host.
async fn check_host(request: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let host = request
        .headers()
        .get(header::HOST)
        .map(|v| v.to_str().unwrap_or(""));
    if !host_allowed(host) {
        tracing::warn!("refused a request for the host {host:?}");
        return (
            StatusCode::MISDIRECTED_REQUEST,
            "This app only answers requests for 127.0.0.1 or localhost.",
        )
            .into_response();
    }
    next.run(request).await
}

async fn stopped(rx: &mut watch::Receiver<bool>) {
    let _ = rx.wait_for(|s| *s).await;
}

async fn upgrade(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let token = query.get("token").map(String::as_str).unwrap_or("");
    if !same_secret(token, &state.shared.token) {
        return (StatusCode::UNAUTHORIZED, "The token is missing or wrong.").into_response();
    }
    let origin = headers
        .get(header::ORIGIN)
        .map(|v| v.to_str().unwrap_or(""));
    if !origin_allowed(origin) {
        tracing::warn!("refused a connection from the page at {origin:?}");
        return (
            StatusCode::FORBIDDEN,
            "Pages from other sites can't connect.",
        )
            .into_response();
    }
    ws.max_message_size(MAX_FRAME)
        .max_frame_size(MAX_FRAME)
        .on_upgrade(move |socket| connection(socket, state))
}

fn close(code: u16, reason: &str) -> Message {
    Message::Close(Some(CloseFrame {
        code,
        reason: reason.into(),
    }))
}

async fn connection(socket: WebSocket, state: AppState) {
    let _alive = state.alive.clone();
    let (mut sink, mut stream) = socket.split();
    let (out, mut out_rx) = mpsc::channel::<Message>(OUT_QUEUE);
    let writer = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            let last = matches!(msg, Message::Close(_));
            if sink.send(msg).await.is_err() || last {
                break;
            }
        }
        let _ = sink.close().await;
    });
    let mut texts = std::pin::pin!(futures::stream::poll_fn(move |cx| loop {
        // Only text says anything here; a close or an error is the end.
        match futures::ready!(stream.poll_next_unpin(cx)) {
            Some(Ok(Message::Text(text))) => return Poll::Ready(Some(text.as_str().to_owned())),
            Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return Poll::Ready(None),
            Some(Ok(_)) => {}
        }
    }));
    let ended = converse(
        &state.shared,
        state.stop.clone(),
        &mut texts,
        Reach::Here,
        |t| out.send(Message::Text(t.into())),
    )
    .await;
    match ended {
        Ended::Behind => {
            let _ = out
                .send(close(4000, "Fell behind on events; reconnect."))
                .await;
        }
        Ended::Stopping => {
            let _ = out.send(close(1001, "The engine is stopping.")).await;
        }
        Ended::Left => {}
    }
    drop(out);
    let _ = tokio::time::timeout(Duration::from_secs(2), writer).await;
}

/// Where the person of a connection is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// At this computer: everything.
    Here,
    /// Somewhere else, through their Promptly server: what `away` lets through.
    Away,
}

/// How a connection ended.
pub enum Ended {
    Left,
    Behind,
    Stopping,
}

/// One connection's requests and events, whatever carries them, until either end is done.
pub async fn converse<S, F, Fut, E>(
    shared: &Shared,
    mut stop: watch::Receiver<bool>,
    texts: &mut S,
    reach: Reach,
    say: F,
) -> Ended
where
    S: futures::Stream<Item = String> + Unpin,
    F: Fn(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), E>>,
{
    let mut events = shared.events.subscribe();
    let mut requests = JoinSet::new();
    loop {
        let reply = tokio::select! {
            text = texts.next() => {
                let Some(text) = text else { return Ended::Left };
                if requests.len() >= MAX_IN_FLIGHT {
                    refuse(&text, ApiError::conflict(
                        "Too many requests at once. Wait a moment and try again.",
                    ))
                } else {
                    let router = shared.router.clone();
                    requests.spawn(async move { answer(&router, &text, reach).await });
                    None
                }
            }
            event = events.recv() => match event {
                Ok(frame) if reach == Reach::Away && !crate::away::event_passes(&frame.event) => None,
                Ok(frame) => serde_json::to_string(&frame)
                    .map_err(|e| tracing::error!("event not encoded: {e}"))
                    .ok(),
                Err(broadcast::error::RecvError::Lagged(n)) => {
                    tracing::warn!("a connection fell {n} events behind and was closed");
                    return Ended::Behind;
                }
                Err(broadcast::error::RecvError::Closed) => return Ended::Left,
            },
            _ = stopped(&mut stop) => return Ended::Stopping,
            Some(done) = requests.join_next(), if !requests.is_empty() => done.ok().flatten(),
        };
        if let Some(reply) = reply {
            if say(reply).await.is_err() {
                return Ended::Left;
            }
        }
    }
    // The requests still running are ended with the set.
}

fn encode(frame: &ResponseFrame) -> Option<String> {
    serde_json::to_string(frame)
        .map_err(|e| tracing::error!("answer not encoded: {e}"))
        .ok()
}

/// An error answer to a frame, if it has an id to answer to.
fn refuse(text: &str, error: ApiError) -> Option<String> {
    let id = serde_json::from_str::<Value>(text)
        .ok()?
        .get("id")?
        .as_u64()
        .and_then(|i| u32::try_from(i).ok())?;
    encode(&ResponseFrame {
        id,
        result: None,
        error: Some(error),
    })
}

/// Run one request. `None` when it cannot be answered (no id could be read from it).
async fn answer(router: &Router, text: &str, reach: Reach) -> Option<String> {
    let frame: RequestFrame = match serde_json::from_str(text) {
        Ok(f) => f,
        Err(e) => {
            tracing::debug!("a frame could not be read: {e}");
            return refuse(
                text,
                ApiError::invalid(format!("That request could not be read: {e}")),
            );
        }
    };
    let method = frame.method;
    if reach == Reach::Away {
        if let Err(error) = crate::away::check(&method, &frame.params) {
            tracing::warn!("{method} was refused from away");
            return refuse(text, error);
        }
    }
    let mut outcome = AssertUnwindSafe(router.dispatch(&method, frame.params))
        .catch_unwind()
        .await
        .unwrap_or_else(|_| {
            tracing::error!("{method} panicked");
            Err(ApiError::internal(
                "Something went wrong inside the app while doing that.",
            ))
        });
    if let (Reach::Away, Ok(answer)) = (reach, &mut outcome) {
        crate::away::without_secrets(&method, answer);
    }
    if let Err(error) = &outcome {
        // What is wrong with a request can quote the request, so that is not written down.
        let why = if error.code == codes::INVALID {
            String::new()
        } else {
            crate::redact::for_log(&error.message, 300)
        };
        if error.code == codes::INTERNAL {
            tracing::error!(code = %error.code, "{method} failed: {why}");
        } else {
            tracing::warn!(code = %error.code, "{method} refused: {why}");
        }
    }
    let response = match outcome {
        Ok(result) => ResponseFrame {
            id: frame.id,
            result: Some(result),
            error: None,
        },
        Err(error) => ResponseFrame {
            id: frame.id,
            result: None,
            error: Some(error),
        },
    };
    encode(&response)
}
