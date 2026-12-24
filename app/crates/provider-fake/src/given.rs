//! Calling a tool the app gave the session, as a real agent does: MCP over plain HTTP on this
//! computer. Only as much HTTP as the app's own tool servers speak.

use std::path::Path;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// Calls a tool of the servers in `file`: the one called `want`, or the first there is. `begin` is told its server and name
/// before the call, and what it gives comes back with what the tool said.
pub(crate) async fn call(
    file: &Path,
    want: Option<&str>,
    input: &Value,
    begin: impl FnOnce(&str, &str) -> String,
) -> Result<(String, String), String> {
    let config: Value = tokio::fs::read(file)
        .await
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .ok_or("the file of tools could not be read")?;
    let servers = config["mcpServers"]
        .as_object()
        .filter(|s| !s.is_empty())
        .ok_or("the file names no server")?;
    for (name, server) in servers {
        let url = server["url"].as_str().ok_or("the server has no address")?;
        let auth = server["headers"]["Authorization"].as_str().unwrap_or("");
        let listed = post(url, auth, "tools/list", json!({})).await?;
        let has = |t: &&Value| want.is_none_or(|w| t["name"] == w);
        let tool = listed["tools"]
            .as_array()
            .and_then(|all| all.iter().find(has))
            .and_then(|t| t["name"].as_str());
        let Some(tool) = tool else { continue };
        let id = begin(name, tool);
        let params = json!({ "name": tool, "arguments": input });
        let done = post(url, auth, "tools/call", params).await?;
        let first = &done["content"][0];
        let said = match first["type"] == "image" {
            true => "a picture".to_owned(),
            false => first["text"].as_str().unwrap_or("").to_owned(),
        };
        return Ok((id, said));
    }
    Err("no tools".into())
}

async fn post(url: &str, auth: &str, method: &str, params: Value) -> Result<Value, String> {
    let (host, path) = url
        .strip_prefix("http://")
        .and_then(|u| u.split_once('/'))
        .ok_or("the address is not http")?;
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }).to_string();
    let request = format!(
        "POST /{path} HTTP/1.1\r\nHost: {host}\r\nAuthorization: {auth}\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let answer = async {
        let mut tcp = TcpStream::connect(host).await?;
        tcp.write_all(request.as_bytes()).await?;
        let mut all = Vec::new();
        tcp.read_to_end(&mut all).await?;
        Ok::<_, std::io::Error>(all)
    }
    .await
    .map_err(|e| e.to_string())?;
    let answer = String::from_utf8_lossy(&answer);
    let (head, body) = answer.split_once("\r\n\r\n").ok_or("no answer")?;
    if !head.starts_with("HTTP/1.1 200") {
        return Err(head.lines().next().unwrap_or("no answer").to_owned());
    }
    let answer: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    Ok(answer["result"].clone())
}
