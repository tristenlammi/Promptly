//! The JSON-RPC that `codex app-server` speaks over standard input and output.
//!
//! One JSON object per line. As the app-server's own `rpc.rs` says, it is JSON-RPC 2.0 with
//! the `"jsonrpc": "2.0"` member left out on the wire; this client leaves it out too and
//! ignores it when it is there. Both sides send requests: ours (`thread/start`, `turn/start`,
//! ...) are answered by id through a table of pending requests, each with a time limit; the
//! program's (approvals, questions) are handed to the translator and answered later by id.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Mutex as StdMutex;
use std::time::Duration;

use pp_provider::process::{LineWriter, ProcessError};
use serde_json::{json, Map, Value};
use tokio::io::AsyncWrite;
use tokio::sync::oneshot;

/// The most requests of ours that may wait for an answer at once. Far above what a session
/// sends; it only stops a bug from growing the table without end.
pub const MAX_PENDING: usize = 256;

/// JSON-RPC "method not found", used to refuse a request of the program's we do not serve.
pub const METHOD_NOT_FOUND: i64 = -32601;

/// One message read from the program, sorted by what it is.
#[derive(Debug, Clone, PartialEq)]
pub enum Incoming {
    /// The answer to one of our requests.
    Response {
        id: Value,
        result: Result<Value, RemoteError>,
    },
    /// The program asks us something and waits for our answer (an approval, a question).
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    /// The program tells us something.
    Notification { method: String, params: Value },
    /// Not a JSON-RPC message; the text says why, for a log line.
    Invalid(String),
}

/// The error member of a response.
#[derive(Debug, Clone, PartialEq)]
pub struct RemoteError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

/// Sort a parsed line. Never fails: what is not a message is [`Incoming::Invalid`].
pub fn classify(value: Value) -> Incoming {
    let Value::Object(mut map) = value else {
        return Incoming::Invalid("the line is not a JSON object".into());
    };
    let id = map
        .remove("id")
        .filter(|i| i.is_string() || i.is_i64() || i.is_u64());
    let method = map.get("method").and_then(Value::as_str).map(str::to_owned);
    let params = map.remove("params").unwrap_or(Value::Null);
    match (id, method) {
        (Some(id), Some(method)) => Incoming::Request { id, method, params },
        (None, Some(method)) => Incoming::Notification { method, params },
        (Some(id), None) => {
            if let Some(error) = map.remove("error") {
                Incoming::Response {
                    id,
                    result: Err(remote_error(error)),
                }
            } else if let Some(result) = map.remove("result") {
                Incoming::Response {
                    id,
                    result: Ok(result),
                }
            } else {
                Incoming::Invalid("a message with an id but no method, result or error".into())
            }
        }
        (None, None) => Incoming::Invalid("a message with neither an id nor a method".into()),
    }
}

fn remote_error(error: Value) -> RemoteError {
    RemoteError {
        code: error.get("code").and_then(Value::as_i64).unwrap_or(0),
        message: error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        data: error.get("data").cloned().filter(|d| !d.is_null()),
    }
}

/// Why a request of ours got no answer.
#[derive(Debug, Clone, PartialEq)]
pub enum RpcError {
    /// The program answered with an error.
    Remote(RemoteError),
    /// No answer within the time limit.
    TimedOut { method: String, seconds: u64 },
    /// The program has stopped, or its input is closed.
    Closed,
    /// The message could not be written.
    Send(String),
    /// Too many requests are already waiting.
    TooBusy,
}

impl RpcError {
    /// In words a person can be shown.
    pub fn sentence(&self) -> String {
        match self {
            RpcError::Remote(e) if e.message.trim().is_empty() => {
                format!("Codex refused the request (error {}).", e.code)
            }
            RpcError::Remote(e) => {
                let m = e.message.trim();
                if m.ends_with('.') {
                    format!("Codex said: {m}")
                } else {
                    format!("Codex said: {m}.")
                }
            }
            RpcError::TimedOut { seconds, .. } => {
                format!("Codex did not answer within {seconds} seconds.")
            }
            RpcError::Closed => "Codex has stopped.".into(),
            RpcError::Send(m) => format!("Couldn't send a message to Codex: {m}"),
            RpcError::TooBusy => "Codex has too many requests waiting; try again shortly.".into(),
        }
    }
}

struct Waiting {
    method: String,
    reply: oneshot::Sender<Result<Value, RpcError>>,
}

/// Our side of the conversation: sends requests and notifications, matches answers to
/// requests, and answers the program's requests. Shared between the session's methods and
/// its reader task.
pub struct RpcClient<W> {
    writer: LineWriter<W>,
    next_id: AtomicI64,
    pending: StdMutex<HashMap<i64, Waiting>>,
    closed: AtomicBool,
}

impl<W: AsyncWrite + Unpin + Send> RpcClient<W> {
    pub fn new(writer: LineWriter<W>) -> Self {
        RpcClient {
            writer,
            next_id: AtomicI64::new(1),
            pending: StdMutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
        }
    }

    /// Send a request and wait, at most `timeout`, for its answer.
    pub async fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, RpcError> {
        if self.closed.load(Ordering::SeqCst) {
            return Err(RpcError::Closed);
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        {
            let mut pending = self.pending.lock().map_err(|_| RpcError::Closed)?;
            if pending.len() >= MAX_PENDING {
                return Err(RpcError::TooBusy);
            }
            pending.insert(
                id,
                Waiting {
                    method: method.to_owned(),
                    reply: tx,
                },
            );
        }
        let message = json!({ "id": id, "method": method, "params": params });
        if let Err(e) = self.writer.send_json(&message).await {
            self.forget(id);
            return Err(send_error(e));
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err(RpcError::Closed),
            Err(_) => {
                self.forget(id);
                Err(RpcError::TimedOut {
                    method: method.to_owned(),
                    seconds: timeout.as_secs().max(1),
                })
            }
        }
    }

    /// Send a notification (no answer expected).
    pub async fn notify(&self, method: &str, params: Option<Value>) -> Result<(), RpcError> {
        let mut message = Map::new();
        message.insert("method".into(), Value::String(method.to_owned()));
        if let Some(p) = params {
            message.insert("params".into(), p);
        }
        self.writer
            .send_json(&Value::Object(message))
            .await
            .map_err(send_error)
    }

    /// Answer a request of the program's.
    pub async fn respond(&self, id: &Value, result: Value) -> Result<(), RpcError> {
        self.writer
            .send_json(&json!({ "id": id, "result": result }))
            .await
            .map_err(send_error)
    }

    /// Refuse a request of the program's.
    pub async fn respond_error(
        &self,
        id: &Value,
        code: i64,
        message: &str,
    ) -> Result<(), RpcError> {
        self.writer
            .send_json(&json!({ "id": id, "error": { "code": code, "message": message } }))
            .await
            .map_err(send_error)
    }

    /// Hand an answer to the request waiting for it. `false` when nobody waits for that id
    /// (it timed out, or the program answered something we never asked).
    pub fn resolve(&self, id: &Value, result: Result<Value, RemoteError>) -> bool {
        let Some(id) = id_number(id) else {
            return false;
        };
        let waiting = self.pending.lock().ok().and_then(|mut p| p.remove(&id));
        match waiting {
            Some(w) => {
                tracing::trace!("codex: answer to {}", w.method);
                let _ = w.reply.send(result.map_err(RpcError::Remote));
                true
            }
            None => false,
        }
    }

    /// The program has gone: every request still waiting fails with [`RpcError::Closed`] and
    /// new ones fail at once.
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        let drained: Vec<Waiting> = self
            .pending
            .lock()
            .map(|mut p| p.drain().map(|(_, w)| w).collect())
            .unwrap_or_default();
        for w in drained {
            let _ = w.reply.send(Err(RpcError::Closed));
        }
    }

    /// Close the program's input (it sees the end of its input and should exit).
    pub async fn close_input(&self) {
        self.writer.close().await;
    }

    /// How many requests are waiting for an answer.
    pub fn pending_count(&self) -> usize {
        self.pending.lock().map(|p| p.len()).unwrap_or(0)
    }

    fn forget(&self, id: i64) {
        if let Ok(mut p) = self.pending.lock() {
            p.remove(&id);
        }
    }
}

fn send_error(e: ProcessError) -> RpcError {
    match e {
        ProcessError::Closed => RpcError::Closed,
        other => RpcError::Send(other.to_string()),
    }
}

/// Our ids are integers; accept one sent back as a string of digits too.
fn id_number(id: &Value) -> Option<i64> {
    id.as_i64()
        .or_else(|| id.as_str().and_then(|s| s.trim().parse().ok()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tokio::io::{AsyncBufReadExt, BufReader};

    #[test]
    fn messages_are_sorted_by_what_they_are() {
        assert_eq!(
            classify(json!({"id": 3, "result": {"ok": true}})),
            Incoming::Response {
                id: json!(3),
                result: Ok(json!({"ok": true}))
            }
        );
        assert_eq!(
            classify(json!({"id": 4, "error": {"code": -32600, "message": "nope"}})),
            Incoming::Response {
                id: json!(4),
                result: Err(RemoteError {
                    code: -32600,
                    message: "nope".into(),
                    data: None
                })
            }
        );
        assert_eq!(
            classify(
                json!({"id": "a1", "method": "item/fileChange/requestApproval", "params": {}})
            ),
            Incoming::Request {
                id: json!("a1"),
                method: "item/fileChange/requestApproval".into(),
                params: json!({})
            }
        );
        assert_eq!(
            classify(json!({"jsonrpc": "2.0", "method": "turn/started", "params": {"x": 1}})),
            Incoming::Notification {
                method: "turn/started".into(),
                params: json!({"x": 1})
            }
        );
        assert!(matches!(classify(json!([1])), Incoming::Invalid(_)));
        assert!(matches!(classify(json!({"id": 1})), Incoming::Invalid(_)));
        assert!(matches!(
            classify(json!({"id": null, "error": {}})),
            Incoming::Invalid(_)
        ));
    }

    /// A client whose output can be read line by line in the test.
    fn client() -> (
        Arc<RpcClient<tokio::io::DuplexStream>>,
        tokio::io::Lines<BufReader<tokio::io::DuplexStream>>,
    ) {
        let (ours, theirs) = tokio::io::duplex(64 * 1024);
        (
            Arc::new(RpcClient::new(LineWriter::new(ours))),
            BufReader::new(theirs).lines(),
        )
    }

    #[tokio::test]
    async fn a_request_gets_the_answer_with_its_id() {
        let (rpc, mut out) = client();
        let r = rpc.clone();
        let call = tokio::spawn(async move {
            r.request("thread/start", json!({"cwd": "/w"}), Duration::from_secs(5))
                .await
        });
        let line = out.next_line().await.unwrap().unwrap();
        let sent: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(sent["method"], "thread/start");
        assert_eq!(sent["params"]["cwd"], "/w");
        assert!(sent.get("jsonrpc").is_none());
        // An answer for an id nobody asked about goes nowhere.
        assert!(!rpc.resolve(&json!(999), Ok(json!({}))));
        assert!(rpc.resolve(&sent["id"], Ok(json!({"thread": {"id": "t"}}))));
        assert_eq!(call.await.unwrap(), Ok(json!({"thread": {"id": "t"}})));
        assert_eq!(rpc.pending_count(), 0);
    }

    #[tokio::test]
    async fn answers_arriving_out_of_order_reach_the_right_caller() {
        let (rpc, mut out) = client();
        let (a, b) = (rpc.clone(), rpc.clone());
        let first =
            tokio::spawn(async move { a.request("one", json!({}), Duration::from_secs(5)).await });
        let id1: Value = serde_json::from_str::<Value>(&out.next_line().await.unwrap().unwrap())
            .unwrap()["id"]
            .clone();
        let second =
            tokio::spawn(async move { b.request("two", json!({}), Duration::from_secs(5)).await });
        let id2: Value = serde_json::from_str::<Value>(&out.next_line().await.unwrap().unwrap())
            .unwrap()["id"]
            .clone();
        assert_ne!(id1, id2);
        rpc.resolve(&id2, Ok(json!("second")));
        rpc.resolve(
            &id1,
            Err(RemoteError {
                code: 1,
                message: "no".into(),
                data: None,
            }),
        );
        assert_eq!(second.await.unwrap(), Ok(json!("second")));
        assert!(matches!(first.await.unwrap(), Err(RpcError::Remote(_))));
    }

    #[tokio::test]
    async fn a_request_with_no_answer_times_out_and_is_forgotten() {
        let (rpc, _out) = client();
        let err = rpc
            .request("turn/interrupt", json!({}), Duration::from_millis(50))
            .await
            .unwrap_err();
        assert_eq!(
            err,
            RpcError::TimedOut {
                method: "turn/interrupt".into(),
                seconds: 1
            }
        );
        assert_eq!(rpc.pending_count(), 0);
        assert!(err.sentence().contains("did not answer"));
    }

    #[tokio::test]
    async fn closing_fails_every_waiting_request_and_later_ones() {
        let (rpc, mut out) = client();
        let r = rpc.clone();
        let call =
            tokio::spawn(async move { r.request("x", json!({}), Duration::from_secs(30)).await });
        out.next_line().await.unwrap().unwrap();
        rpc.close();
        assert_eq!(call.await.unwrap(), Err(RpcError::Closed));
        assert_eq!(
            rpc.request("y", json!({}), Duration::from_secs(1)).await,
            Err(RpcError::Closed)
        );
    }

    #[tokio::test]
    async fn responses_and_notifications_have_the_wire_shape() {
        let (rpc, mut out) = client();
        rpc.respond(&json!(7), json!({"decision": "accept"}))
            .await
            .unwrap();
        rpc.respond_error(&json!("s1"), METHOD_NOT_FOUND, "no")
            .await
            .unwrap();
        rpc.notify("initialized", None).await.unwrap();
        let read = |l: String| serde_json::from_str::<Value>(&l).unwrap();
        assert_eq!(
            read(out.next_line().await.unwrap().unwrap()),
            json!({"id": 7, "result": {"decision": "accept"}})
        );
        assert_eq!(
            read(out.next_line().await.unwrap().unwrap()),
            json!({"id": "s1", "error": {"code": -32601, "message": "no"}})
        );
        assert_eq!(
            read(out.next_line().await.unwrap().unwrap()),
            json!({"method": "initialized"})
        );
    }

    #[test]
    fn errors_read_as_sentences() {
        let e = RpcError::Remote(RemoteError {
            code: -32600,
            message: "thread not found".into(),
            data: None,
        });
        assert_eq!(e.sentence(), "Codex said: thread not found.");
        assert!(RpcError::Closed.sentence().ends_with('.'));
    }
}
