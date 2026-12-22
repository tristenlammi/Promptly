//! A JSON-RPC 2.0 client over the line transport: requests with ids, a table of pending
//! requests each answered once (with a time limit), notifications, and answers to the
//! requests the agent sends us.
//!
//! The reading side is not here: whoever owns the connection reads lines, turns them into
//! [`Incoming`] with [`classify`] in order, and hands responses to [`Rpc::resolve`]. Keeping
//! one reader in order is what lets a session process the `session/update`s an agent sent
//! *before* answering a request before it sees the answer.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use pp_provider::process::{JsonLines, LineWriter, ProcessError};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, oneshot};

/// The most requests of ours that may wait for an answer at once. A session has a handful
/// at most (a prompt and a setting or two); more means something is stuck.
pub const MAX_PENDING: usize = 64;

/// A JSON-RPC error object.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> RpcError {
        RpcError {
            code,
            message: message.into(),
            data: None,
        }
    }

    pub fn method_not_found(method: &str) -> RpcError {
        RpcError::new(
            crate::wire::codes::METHOD_NOT_FOUND,
            format!("Method not found: {method}"),
        )
    }

    fn from_value(v: &Value) -> RpcError {
        RpcError {
            code: v.get("code").and_then(Value::as_i64).unwrap_or(0),
            message: v
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .chars()
                .take(2000)
                .collect(),
            data: v.get("data").cloned(),
        }
    }

    fn to_value(&self) -> Value {
        let mut v = json!({ "code": self.code, "message": self.message });
        if let Some(d) = &self.data {
            v["data"] = d.clone();
        }
        v
    }
}

/// One message from the agent.
#[derive(Debug, Clone, PartialEq)]
pub enum Incoming {
    /// The agent asks us something and waits for [`Rpc::respond`] with this `id`.
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    Notification {
        method: String,
        params: Value,
    },
    /// The answer to one of our requests.
    Response {
        id: Value,
        result: Result<Value, RpcError>,
    },
}

/// What kind of JSON-RPC message `v` is, or `None` when it is none (logged by the caller).
pub fn classify(v: Value) -> Option<Incoming> {
    let Value::Object(mut obj) = v else {
        return None;
    };
    let method = obj.get("method").and_then(Value::as_str).map(str::to_owned);
    let id = obj.remove("id").filter(|i| !i.is_null());
    match (method, id) {
        (Some(method), Some(id)) => Some(Incoming::Request {
            id,
            method,
            params: obj.remove("params").unwrap_or(Value::Null),
        }),
        (Some(method), None) => Some(Incoming::Notification {
            method,
            params: obj.remove("params").unwrap_or(Value::Null),
        }),
        (None, Some(id)) => {
            let result = if let Some(err) = obj.get("error").filter(|e| !e.is_null()) {
                Err(RpcError::from_value(err))
            } else {
                Ok(obj.remove("result").unwrap_or(Value::Null))
            };
            Some(Incoming::Response { id, result })
        }
        (None, None) => None,
    }
}

/// Why a request of ours did not get a result.
#[derive(Debug, Clone, PartialEq)]
pub enum CallError {
    /// The agent answered with an error.
    Rpc(RpcError),
    TimedOut {
        method: String,
        seconds: u64,
    },
    /// The connection is gone (the program ended or its input was closed).
    Closed,
    /// Too many requests are already waiting.
    Busy,
    /// Writing the request failed.
    Send(String),
}

impl CallError {
    /// A sentence about this failure for `what` (the agent's name).
    pub fn sentence(&self, what: &str) -> String {
        match self {
            CallError::Rpc(e) if e.message.trim().is_empty() => {
                format!("{what} reported an error (code {}).", e.code)
            }
            CallError::Rpc(e) => format!("{what} reported an error: {}", e.message.trim()),
            CallError::TimedOut { seconds, .. } => {
                format!("{what} did not answer within {seconds} seconds.")
            }
            CallError::Closed => format!("{what} has stopped."),
            CallError::Busy => format!("{what} has too many requests waiting for an answer."),
            CallError::Send(e) => format!("Couldn't send a message to {what}: {e}"),
        }
    }

    pub fn code(&self) -> Option<i64> {
        match self {
            CallError::Rpc(e) => Some(e.code),
            _ => None,
        }
    }
}

impl From<ProcessError> for CallError {
    fn from(e: ProcessError) -> Self {
        match e {
            ProcessError::Closed => CallError::Closed,
            other => CallError::Send(other.to_string()),
        }
    }
}

type Waiter = oneshot::Sender<Result<Value, RpcError>>;

/// The sending half of a JSON-RPC connection, shared by everything that talks to one agent.
pub struct Rpc<W> {
    writer: LineWriter<W>,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, Waiter>>,
    closed: AtomicBool,
}

impl<W: AsyncWrite + Unpin + Send> Rpc<W> {
    pub fn new(writer: LineWriter<W>) -> Rpc<W> {
        Rpc {
            writer,
            next_id: AtomicU64::new(0),
            pending: Mutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
        }
    }

    fn table(&self) -> std::sync::MutexGuard<'_, HashMap<u64, Waiter>> {
        self.pending.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Send a request and wait for its answer, at most `timeout` (`None`: as long as it
    /// takes, for a prompt). On a timeout the request is forgotten; a late answer is ignored.
    pub async fn call(
        &self,
        method: &str,
        params: Value,
        timeout: Option<Duration>,
    ) -> Result<Value, CallError> {
        let (id, rx) = self.start_call(method, params).await?;
        let answer = match timeout {
            None => rx.await,
            Some(limit) => match tokio::time::timeout(limit, rx).await {
                Ok(r) => r,
                Err(_) => {
                    self.table().remove(&id);
                    return Err(CallError::TimedOut {
                        method: method.to_owned(),
                        seconds: limit.as_secs().max(1),
                    });
                }
            },
        };
        match answer {
            Ok(Ok(v)) => Ok(v),
            Ok(Err(e)) => Err(CallError::Rpc(e)),
            Err(_) => Err(CallError::Closed),
        }
    }

    /// Send a request and return its id and the receiver its answer arrives on.
    pub async fn start_call(
        &self,
        method: &str,
        params: Value,
    ) -> Result<(u64, oneshot::Receiver<Result<Value, RpcError>>), CallError> {
        if self.closed.load(Ordering::SeqCst) {
            return Err(CallError::Closed);
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        {
            let mut table = self.table();
            if table.len() >= MAX_PENDING {
                return Err(CallError::Busy);
            }
            table.insert(id, tx);
        }
        let msg = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        if let Err(e) = self.writer.send_json(&msg).await {
            self.table().remove(&id);
            return Err(e.into());
        }
        Ok((id, rx))
    }

    /// Send a notification (no answer).
    pub async fn notify(&self, method: &str, params: Value) -> Result<(), CallError> {
        let msg = json!({ "jsonrpc": "2.0", "method": method, "params": params });
        self.writer.send_json(&msg).await.map_err(Into::into)
    }

    /// Answer a request the agent sent.
    pub async fn respond(
        &self,
        id: Value,
        result: Result<Value, RpcError>,
    ) -> Result<(), CallError> {
        let msg = match result {
            Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
            Err(e) => json!({ "jsonrpc": "2.0", "id": id, "error": e.to_value() }),
        };
        self.writer.send_json(&msg).await.map_err(Into::into)
    }

    /// Hand an answer to whoever waits for it. `false` when no request of ours has that id
    /// (answered already, timed out, or never sent).
    pub fn resolve(&self, id: &Value, result: Result<Value, RpcError>) -> bool {
        let Some(n) = id
            .as_u64()
            .or_else(|| id.as_str().and_then(|s| s.parse().ok()))
        else {
            return false;
        };
        match self.table().remove(&n) {
            Some(tx) => {
                let _ = tx.send(result);
                true
            }
            None => false,
        }
    }

    /// The connection is gone: every waiting request fails with [`CallError::Closed`] and
    /// new ones are refused.
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.table().clear();
    }

    /// Close the agent's input (it sees the end of the stream).
    pub async fn close_input(&self) {
        self.writer.close().await;
    }

    pub fn pending_count(&self) -> usize {
        self.table().len()
    }
}

/// How many messages may wait between the reader and whoever handles them before the
/// reader stops reading (and the agent, writing, waits).
pub const INCOMING_QUEUE: usize = 1024;

/// Read JSON lines from the agent until the end of the stream, sending each message on
/// `tx` in order. Lines that are not JSON or not JSON-RPC are logged and skipped.
pub async fn read_incoming<R: AsyncRead + Unpin>(
    mut lines: JsonLines<R>,
    tx: mpsc::Sender<Incoming>,
    what: &str,
) {
    loop {
        let value = match lines.next_value(what).await {
            Ok(Some(v)) => v,
            Ok(None) => return,
            Err(e) => {
                tracing::warn!("{what}: reading its output failed: {e}");
                return;
            }
        };
        match classify(value) {
            Some(msg) => {
                if tx.send(msg).await.is_err() {
                    return;
                }
            }
            None => tracing::warn!("{what}: skipped a line that is not a JSON-RPC message"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tokio::io::{AsyncBufReadExt, BufReader};

    /// An `Rpc` whose output can be read back line by line.
    fn pair() -> (
        Arc<Rpc<tokio::io::DuplexStream>>,
        tokio::io::Lines<BufReader<tokio::io::DuplexStream>>,
    ) {
        let (ours, theirs) = tokio::io::duplex(64 * 1024);
        (
            Arc::new(Rpc::new(LineWriter::new(ours))),
            BufReader::new(theirs).lines(),
        )
    }

    async fn next_json(lines: &mut tokio::io::Lines<BufReader<tokio::io::DuplexStream>>) -> Value {
        let line = lines.next_line().await.unwrap().unwrap();
        serde_json::from_str(&line).unwrap()
    }

    #[test]
    fn messages_are_classified() {
        assert_eq!(
            classify(json!({"jsonrpc":"2.0","id":3,"method":"m","params":{"a":1}})),
            Some(Incoming::Request {
                id: json!(3),
                method: "m".into(),
                params: json!({"a":1})
            })
        );
        assert_eq!(
            classify(json!({"jsonrpc":"2.0","method":"n"})),
            Some(Incoming::Notification {
                method: "n".into(),
                params: Value::Null
            })
        );
        assert_eq!(
            classify(json!({"jsonrpc":"2.0","id":"x","result":{"ok":true}})),
            Some(Incoming::Response {
                id: json!("x"),
                result: Ok(json!({"ok":true}))
            })
        );
        assert_eq!(
            classify(json!({"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"auth"}})),
            Some(Incoming::Response {
                id: json!(1),
                result: Err(RpcError::new(-32000, "auth"))
            })
        );
        assert_eq!(classify(json!({"jsonrpc":"2.0"})), None);
        assert_eq!(classify(json!([1, 2])), None);
        // A null id is a notification in JSON-RPC terms.
        assert!(matches!(
            classify(json!({"id": null, "method": "n"})),
            Some(Incoming::Notification { .. })
        ));
    }

    #[tokio::test]
    async fn a_call_gets_the_answer_with_its_id() {
        let (rpc, mut out) = pair();
        let r2 = rpc.clone();
        let call = tokio::spawn(async move {
            r2.call("initialize", json!({"x": 1}), Some(Duration::from_secs(5)))
                .await
        });
        let sent = next_json(&mut out).await;
        assert_eq!(sent["jsonrpc"], "2.0");
        assert_eq!(sent["method"], "initialize");
        assert_eq!(sent["params"], json!({"x": 1}));
        // An answer for an id nobody waits for is not taken.
        assert!(!rpc.resolve(&json!(999), Ok(json!(null))));
        assert!(rpc.resolve(&sent["id"], Ok(json!({"protocolVersion": 1}))));
        assert_eq!(call.await.unwrap(), Ok(json!({"protocolVersion": 1})));
        assert_eq!(rpc.pending_count(), 0);
    }

    #[tokio::test]
    async fn concurrent_calls_are_matched_by_id_not_order() {
        let (rpc, mut out) = pair();
        let (a, b) = (rpc.clone(), rpc.clone());
        let ca = tokio::spawn(async move { a.call("a", json!({}), None).await });
        let first = next_json(&mut out).await;
        let cb = tokio::spawn(async move { b.call("b", json!({}), None).await });
        let second = next_json(&mut out).await;
        assert_ne!(first["id"], second["id"]);
        // Answer as a string id, in reverse order: still matched.
        let second_id = json!(second["id"].as_u64().unwrap().to_string());
        rpc.resolve(&second_id, Ok(json!("B")));
        rpc.resolve(&first["id"], Err(RpcError::new(-32602, "bad")));
        assert_eq!(cb.await.unwrap(), Ok(json!("B")));
        assert_eq!(
            ca.await.unwrap(),
            Err(CallError::Rpc(RpcError::new(-32602, "bad")))
        );
    }

    #[tokio::test]
    async fn a_call_times_out_and_a_late_answer_is_ignored() {
        let (rpc, mut out) = pair();
        let r = rpc
            .call("slow", json!({}), Some(Duration::from_millis(50)))
            .await;
        assert!(matches!(r, Err(CallError::TimedOut { .. })), "{r:?}");
        let sent = next_json(&mut out).await;
        assert!(!rpc.resolve(&sent["id"], Ok(json!(1))));
        assert_eq!(rpc.pending_count(), 0);
    }

    #[tokio::test]
    async fn closing_fails_every_waiting_call() {
        let (rpc, _out) = pair();
        let r2 = rpc.clone();
        let call = tokio::spawn(async move { r2.call("x", json!({}), None).await });
        while rpc.pending_count() == 0 {
            tokio::task::yield_now().await;
        }
        rpc.close();
        assert_eq!(call.await.unwrap(), Err(CallError::Closed));
        assert_eq!(rpc.call("y", json!({}), None).await, Err(CallError::Closed));
    }

    #[tokio::test]
    async fn notifications_and_answers_have_the_right_shape() {
        let (rpc, mut out) = pair();
        rpc.notify("session/cancel", json!({"sessionId": "s"}))
            .await
            .unwrap();
        assert_eq!(
            next_json(&mut out).await,
            json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"s"}})
        );
        rpc.respond(json!(7), Ok(json!({"outcome": {"outcome": "cancelled"}})))
            .await
            .unwrap();
        assert_eq!(
            next_json(&mut out).await,
            json!({"jsonrpc":"2.0","id":7,"result":{"outcome":{"outcome":"cancelled"}}})
        );
        rpc.respond(
            json!("r1"),
            Err(RpcError::method_not_found("fs/read_text_file")),
        )
        .await
        .unwrap();
        let err = next_json(&mut out).await;
        assert_eq!(err["id"], "r1");
        assert_eq!(err["error"]["code"], -32601);
    }

    #[tokio::test]
    async fn the_reader_keeps_order_and_skips_junk() {
        let input: &'static [u8] = b"{\"jsonrpc\":\"2.0\",\"method\":\"a\"}\nnot json\n{\"x\":1}\n{\"jsonrpc\":\"2.0\",\"id\":0,\"result\":{}}\n";
        let (tx, mut rx) = mpsc::channel(8);
        read_incoming(JsonLines::new(input), tx, "test").await;
        assert!(matches!(
            rx.recv().await,
            Some(Incoming::Notification { .. })
        ));
        assert!(matches!(rx.recv().await, Some(Incoming::Response { .. })));
        assert!(rx.recv().await.is_none());
    }
}
