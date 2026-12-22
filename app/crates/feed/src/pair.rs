//! Asking the server to let this computer in. It works like signing a TV in: the server gives
//! a code, the person confirms it in Promptly where they are signed in, and this computer
//! collects a key of its own.

use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::saved::Link;

const EVERY: Duration = Duration::from_secs(2);
const TOO_OLD: &str =
    "Your Promptly server can't do this yet. Update it to the newest version, then try again.";

#[derive(Deserialize)]
pub struct Asked {
    pub code: String,
    secret: String,
}

#[derive(Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum Answer {
    Waiting,
    Denied,
    Expired,
    Linked {
        id: String,
        key: String,
        username: String,
    },
}

fn http() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(15))
        .user_agent(concat!("PromptlyProjects/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| {
            tracing::warn!("no way to ask the server: {e}");
            "Your Promptly server couldn't be asked.".to_owned()
        })
}

/// The status and the body of one question. The body is small or it is not read.
async fn ask(http: &reqwest::Client, url: String, body: &Value) -> Result<(u16, Vec<u8>), String> {
    let no_answer = |_| "Your Promptly server didn't answer. Try again in a moment.".to_owned();
    let mut answer = http
        .post(url)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(no_answer)?;
    let mut read = Vec::new();
    while let Some(chunk) = answer.chunk().await.map_err(no_answer)? {
        read.extend_from_slice(&chunk);
        if read.len() > 64 * 1024 {
            return Err(TOO_OLD.into());
        }
    }
    Ok((answer.status().as_u16(), read))
}

pub async fn start(server: &str, name: &str) -> Result<Asked, String> {
    let body = json!({ "name": name, "platform": std::env::consts::OS });
    let url = format!("{server}/api/computer-models/link/start");
    let (status, read) = ask(&http()?, url, &body).await?;
    match status {
        200 => serde_json::from_slice(&read).map_err(|_| TOO_OLD.into()),
        429 => Err("That was tried too often. Wait a minute, then try again.".into()),
        _ => Err(TOO_OLD.into()),
    }
}

/// Waits for the person's answer.
pub async fn wait(server: &str, asked: &Asked) -> Result<Link, String> {
    let http = http()?;
    let url = format!("{server}/api/computer-models/link/collect");
    let body = json!({ "secret": asked.secret });
    loop {
        tokio::time::sleep(EVERY).await;
        // A server that restarts, or a line that drops for a moment, ends nothing: the code
        // runs out by itself.
        let Ok((200, read)) = ask(&http, url.clone(), &body).await else {
            continue;
        };
        match serde_json::from_slice(&read) {
            Ok(Answer::Linked { id, key, username }) => {
                return Ok(Link {
                    server: server.to_owned(),
                    id,
                    key,
                    username,
                })
            }
            Ok(Answer::Denied) => return Err("It wasn't allowed in Promptly.".into()),
            Ok(Answer::Expired) => return Err("The code ran out. Try again.".into()),
            Ok(Answer::Waiting) | Err(_) => {}
        }
    }
}
