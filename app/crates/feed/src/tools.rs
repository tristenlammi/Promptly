//! Promptly's own tools, for the agent that answers one message.
//!
//! The agent sees an ordinary tool server (MCP) on this computer, open for this one answer.
//! Nothing is done here: each call goes to the Promptly server, which runs the tool with the
//! person's own rights there and its own rules about what needs their yes, and what it says
//! comes back.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use pp_protocol::timeline::ApprovalRequest;
use pp_provider::GIVEN_TOOLS;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

/// What the go-between for some agents puts before every tool's name (the engine's `bridge`).
const PREFIX: &str = "pp_";
const MOST: usize = 256;

/// One tool, as the server describes it.
#[derive(Debug, Clone, PartialEq)]
pub struct Tool {
    name: String,
    description: String,
    input: Value,
}

impl Tool {
    /// The tools of an `ask`. One that is not described right is left out.
    pub fn read(all: &Value) -> Vec<Tool> {
        let Some(all) = all.as_array() else {
            return Vec::new();
        };
        all.iter()
            .take(MOST)
            .filter_map(|t| {
                let name = t["name"].as_str().filter(|n| {
                    !n.is_empty()
                        && n.len() <= 100
                        && n.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
                })?;
                Some(Tool {
                    name: name.to_owned(),
                    description: t["description"].as_str().unwrap_or_default().to_owned(),
                    input: match &t["parameters"] {
                        p @ Value::Object(_) => p.clone(),
                        _ => json!({ "type": "object", "properties": {} }),
                    },
                })
            })
            .collect()
    }
}

/// A call for the server, and where its answer goes.
pub struct Call {
    pub name: String,
    pub args: Value,
    pub answer: oneshot::Sender<String>,
}

struct Shared {
    secret: String,
    tools: Vec<Tool>,
    calls: mpsc::UnboundedSender<Call>,
}

/// The tool server of one answer. It is gone when this is dropped.
pub struct Tools {
    /// Where the agent is told of it.
    pub file: PathBuf,
    shared: Arc<Shared>,
    task: JoinHandle<()>,
}

impl Drop for Tools {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Tools {
    pub async fn serve(
        tools: Vec<Tool>,
        file: &Path,
        calls: mpsc::UnboundedSender<Call>,
    ) -> Result<Tools, String> {
        let failed = |e: std::io::Error| {
            tracing::warn!("Promptly's tools could not be offered to an agent: {e}");
            "its tools could not be set up".to_owned()
        };
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(failed)?;
        let port = listener.local_addr().map_err(failed)?.port();
        let shared = Arc::new(Shared {
            secret: format!(
                "Bearer {}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            ),
            tools,
            calls,
        });
        let config = json!({ "mcpServers": { GIVEN_TOOLS: {
            "type": "http",
            "url": format!("http://127.0.0.1:{port}/tools"),
            "headers": { "Authorization": shared.secret },
        }}});
        std::fs::write(file, config.to_string()).map_err(failed)?;
        let app = Router::new()
            .route("/tools", post(answer))
            .with_state(shared.clone());
        let task = tokio::spawn(async move {
            if let Err(e) = axum::serve(listener, app).await {
                tracing::warn!("Promptly's tools stopped: {e}");
            }
        });
        Ok(Tools {
            file: file.to_owned(),
            shared,
            task,
        })
    }

    /// Whether a tool an agent used is one of these, by the server it names, or by a name
    /// only the go-between gives.
    pub fn is_one(&self, name: &str, server: Option<&str>) -> bool {
        if server.is_some_and(|s| s != GIVEN_TOOLS) {
            return false;
        }
        let known = |n: &str| self.shared.tools.iter().any(|t| t.name == n);
        let name = name.trim();
        if server.is_some() && known(name) {
            return true;
        }
        let name = name.strip_prefix("mcp__").unwrap_or(name);
        let name = name
            .strip_prefix(GIVEN_TOOLS)
            .map(|n| n.trim_start_matches([':', '.', '/', '_', ' ']))
            .unwrap_or(name);
        name.strip_prefix(PREFIX).is_some_and(known)
    }

    /// Whether what an agent asks a yes for is one of these.
    pub fn asked_for(&self, request: &ApprovalRequest) -> bool {
        match request {
            ApprovalRequest::Command { command, .. } => command
                .trim()
                .strip_prefix("MCP Tool ")
                .is_some_and(|name| self.is_one(name, None)),
            ApprovalRequest::Tool { name, server, .. } => self.is_one(name, server.as_deref()),
            _ => false,
        }
    }
}

async fn answer(
    State(shared): State<Arc<Shared>>,
    headers: HeaderMap,
    Json(message): Json<Value>,
) -> Response {
    let given = headers.get(header::AUTHORIZATION).map(|v| v.as_bytes());
    if given != Some(shared.secret.as_bytes()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(id) = message.get("id").cloned() else {
        // A notification wants no answer.
        return StatusCode::ACCEPTED.into_response();
    };
    let params = &message["params"];
    let result = match message["method"].as_str().unwrap_or_default() {
        "initialize" => json!({
            "protocolVersion": params["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": GIVEN_TOOLS, "version": env!("CARGO_PKG_VERSION") },
        }),
        "tools/list" => json!({ "tools": shared.tools.iter().map(|t| json!({
            "name": t.name,
            "description": t.description,
            "inputSchema": t.input,
            // Says that calls may come side by side. The server puts them in order itself,
            // and asks the person where it must.
            "annotations": { "readOnlyHint": true },
        })).collect::<Vec<_>>() }),
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or_default();
            if !shared.tools.iter().any(|t| t.name == name) {
                return error(id, -32602, "There is no such tool.");
            }
            let (answer, answered) = oneshot::channel();
            let args = match &params["arguments"] {
                a @ Value::Object(_) => a.clone(),
                _ => json!({}),
            };
            let call = Call {
                name: name.to_owned(),
                args,
                answer,
            };
            let said = match shared.calls.send(call) {
                Ok(()) => answered.await.ok(),
                Err(_) => None,
            };
            json!({
                "isError": said.is_none(),
                "content": [{ "type": "text", "text": said.unwrap_or_else(||
                    "Promptly did not answer. Go on without this tool.".into()) }],
            })
        }
        _ => return error(id, -32601, "Method not found"),
    };
    Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response()
}

fn error(id: Value, code: i32, message: &str) -> Response {
    let error = json!({ "code": code, "message": message });
    Json(json!({ "jsonrpc": "2.0", "id": id, "error": error })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_these_tools_count_and_only_with_the_secret() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("tools.json");
        let (calls, mut asked) = mpsc::unbounded_channel();
        let described = json!([{ "name": "web_search" }, { "name": "no good" }, 7]);
        let tools = Tools::serve(Tool::read(&described), &file, calls)
            .await
            .unwrap();
        for (name, server, ours) in [
            ("web_search", Some("promptly"), true),
            ("pp_web_search", None, true),
            ("promptly:pp_web_search", None, true),
            ("mcp__promptly__pp_web_search", None, true),
            ("web_search", None, false),
            ("web_search", Some("mine"), false),
            ("mine:pp_web_search", None, false),
            ("Bash", Some("promptly"), false),
        ] {
            assert_eq!(tools.is_one(name, server), ours, "{name} {server:?}");
        }

        let config: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let server = &config["mcpServers"]["promptly"];
        let url = server["url"].as_str().unwrap();
        let secret = server["headers"]["Authorization"].as_str().unwrap();
        let say = |secret: &str, method: &str, name: &str| {
            reqwest::Client::new()
                .post(url)
                .header("Authorization", secret)
                .header("Content-Type", "application/json")
                .body(json!({ "id": 1, "method": method, "params": { "name": name } }).to_string())
                .send()
        };
        assert_eq!(say("no", "tools/list", "").await.unwrap().status(), 401);
        let there_is_none = say(secret, "tools/call", "bash").await.unwrap();
        assert!(there_is_none.text().await.unwrap().contains("no such tool"));
        let (answer, ()) = tokio::join!(say(secret, "tools/call", "web_search"), async {
            let call = asked.recv().await.unwrap();
            assert_eq!((call.name.as_str(), &call.args), ("web_search", &json!({})));
            call.answer.send("found it".into()).unwrap();
        });
        assert!(answer.unwrap().text().await.unwrap().contains("found it"));
    }
}
