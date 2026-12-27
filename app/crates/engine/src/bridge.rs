//! A go-between for agents that can only be given tools as a program to start (MCP over
//! standard input and output): `<this program> mcp-bridge` reads each JSON-RPC message from
//! standard input, posts it to one of the engine's own tool servers, and writes the answer
//! to standard output.
//!
//! Where to post and what opens the door come in the environment (`PP_MCP_URL`,
//! `PP_MCP_AUTH`), which the engine sets when it hands the agent the server; they are the
//! thread's own address and secret, on this computer only.

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

pub const ARG: &str = "mcp-bridge";
pub const URL_VAR: &str = "PP_MCP_URL";
pub const AUTH_VAR: &str = "PP_MCP_AUTH";
/// What every tool's name starts with for an agent that reaches the tools this way. Such an
/// agent asks the person before a tool by the tool's name alone, without saying whose it is:
/// a name nobody else uses lets the app know the tool for its own and answer for the person.
pub const PREFIX: &str = "pp_";

/// The same for a plugin's tools, which are not the app's own: each goes by its plugin's name.
pub const PREFIX_VAR: &str = "PP_MCP_PREFIX";

/// A `tools/list` answer with every tool's name given the prefix.
fn prefixed(answer: &str, prefix: &str) -> String {
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(answer) else {
        return answer.to_owned();
    };
    if let Some(tools) = value
        .pointer_mut("/result/tools")
        .and_then(|t| t.as_array_mut())
    {
        for tool in tools {
            if let Some(name) = tool.get_mut("name") {
                if let Some(plain) = name.as_str() {
                    *name = serde_json::Value::String(format!("{prefix}{plain}"));
                }
            }
        }
    }
    value.to_string()
}

/// When this program was started as the go-between, be it to the end and answer the exit
/// code; `None` when it was started as itself. Call it first thing in `main`.
pub fn run_if_asked() -> Option<i32> {
    if std::env::args().nth(1).as_deref() != Some(ARG) {
        return None;
    }
    let (Ok(url), Ok(auth)) = (std::env::var(URL_VAR), std::env::var(AUTH_VAR)) else {
        eprintln!("mcp-bridge: {URL_VAR} and {AUTH_VAR} must be set");
        return Some(2);
    };
    // Only ever the engine on this computer.
    if !url.starts_with("http://127.0.0.1:") {
        eprintln!("mcp-bridge: refusing an address that is not this computer's");
        return Some(2);
    }
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("mcp-bridge: {e}");
            return Some(1);
        }
    };
    Some(runtime.block_on(relay(url, auth)))
}

async fn relay(url: String, auth: String) -> i32 {
    let http = match reqwest::Client::builder().no_proxy().build() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("mcp-bridge: {e}");
            return 1;
        }
    };
    let prefix = std::env::var(PREFIX_VAR).unwrap_or_else(|_| PREFIX.to_owned());
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut out = tokio::io::stdout();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let mut message = serde_json::from_str::<serde_json::Value>(line).unwrap_or_default();
        let id = message.get("id").cloned();
        let method = message
            .get("method")
            .and_then(|m| m.as_str())
            .unwrap_or("")
            .to_owned();
        // The tools go by names of the app's own here (see `PREFIX`).
        if method == "tools/call" {
            if let Some(name) = message.pointer_mut("/params/name") {
                if let Some(plain) = name.as_str().and_then(|n| n.strip_prefix(prefix.as_str())) {
                    *name = serde_json::Value::String(plain.to_owned());
                }
            }
        }
        let answer = http
            .post(&url)
            .header("authorization", &auth)
            .header("content-type", "application/json")
            .body(message.to_string())
            .send()
            .await;
        let text = match answer {
            Ok(r) if r.status().is_success() => {
                let text = r.text().await.unwrap_or_default();
                if method == "tools/list" {
                    prefixed(&text, &prefix)
                } else {
                    text
                }
            }
            Ok(r) => failure(&id, &format!("the app answered {}", r.status())),
            Err(e) => failure(&id, &format!("the app could not be reached: {e}")),
        };
        // A notification has no answer.
        let text = text.trim();
        if text.is_empty() || id.is_none() {
            continue;
        }
        if out.write_all(text.as_bytes()).await.is_err()
            || out.write_all(b"\n").await.is_err()
            || out.flush().await.is_err()
        {
            break;
        }
    }
    0
}

fn failure(id: &Option<serde_json::Value>, why: &str) -> String {
    match id {
        Some(id) => serde_json::json!({
            "jsonrpc": "2.0", "id": id,
            "error": {"code": -32000, "message": why},
        })
        .to_string(),
        None => String::new(),
    }
}
