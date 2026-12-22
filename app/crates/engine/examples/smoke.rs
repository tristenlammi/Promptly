//! The backend end to end, for a person to watch: starts `pp-engine --fake` on a temporary
//! data folder, adds a temporary project, makes a thread on the fake agent, runs a turn that
//! writes a file, and prints what changed. Run by `scripts/smoke.sh`.
//!
//!     smoke <path to pp-engine>
//!
//! Exits 0 when the turn completed and its diff shows the file it wrote. The engine is its
//! child: it is stopped (its standard input closed) at the end, and killed if it does not
//! stop, so nothing is left running.

use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio_tungstenite::tungstenite::Message;

type Ws =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

const LIMIT: Duration = Duration::from_secs(30);

struct Client {
    ws: Ws,
    next: u32,
}

impl Client {
    /// One request; events that arrive meanwhile are passed over.
    async fn call(&mut self, method: &str, params: Value) -> anyhow::Result<Value> {
        self.next += 1;
        let id = self.next;
        let frame = json!({"id": id, "method": method, "params": params});
        self.ws
            .send(Message::Text(frame.to_string().into()))
            .await?;
        loop {
            let msg = tokio::time::timeout(LIMIT, self.ws.next())
                .await
                .map_err(|_| anyhow::anyhow!("{method} was not answered in time"))?
                .ok_or_else(|| anyhow::anyhow!("the engine closed the connection"))??;
            let Message::Text(text) = msg else { continue };
            let v: Value = serde_json::from_str(text.as_str())?;
            if v["id"] != id {
                continue;
            }
            if let Some(e) = v.get("error") {
                anyhow::bail!("{method}: {}", e["message"]);
            }
            return Ok(v["result"].clone());
        }
    }
}

#[tokio::main]
async fn main() {
    match run().await {
        Ok(()) => println!("smoke: ok"),
        Err(e) => {
            eprintln!("smoke: FAILED: {e}");
            std::process::exit(1);
        }
    }
}

async fn run() -> anyhow::Result<()> {
    let engine_path = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .ok_or_else(|| anyhow::anyhow!("usage: smoke <path to pp-engine>"))?;
    let temp = tempfile::tempdir()?;
    let data = temp.path().join("data");
    let project = temp.path().join("demo-project");
    std::fs::create_dir_all(&project)?;
    std::fs::write(
        project.join("README.md"),
        "# Demo\n\nA folder for the smoke test.\n",
    )?;

    println!("smoke: starting {} --fake", engine_path.display());
    let mut engine = tokio::process::Command::new(&engine_path)
        .args(["--fake", "--port", "0", "--data-dir"])
        .arg(&data)
        .env("RUST_LOG", "warn")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()?;
    let stdout = engine
        .stdout
        .take()
        .ok_or_else(|| anyhow::anyhow!("no output from the engine"))?;
    let mut lines = BufReader::new(stdout).lines();
    let ready = tokio::time::timeout(LIMIT, lines.next_line())
        .await
        .map_err(|_| anyhow::anyhow!("the engine did not say it was ready"))??
        .ok_or_else(|| anyhow::anyhow!("the engine stopped before it was ready"))?;
    let ready: Value = serde_json::from_str(&ready)?;
    let url = format!(
        "ws://127.0.0.1:{}/ws?token={}",
        ready["port"],
        ready["token"].as_str().unwrap_or_default()
    );
    println!("smoke: engine ready on port {}", ready["port"]);

    let outcome = scenario(&url, &project).await;

    // Closing its standard input is how the engine is told to stop.
    drop(engine.stdin.take());
    match tokio::time::timeout(Duration::from_secs(15), engine.wait()).await {
        Ok(status) => println!("smoke: engine stopped ({})", status?),
        Err(_) => {
            engine.kill().await?;
            anyhow::bail!("the engine did not stop within 15 s and was killed");
        }
    }
    outcome
}

async fn scenario(url: &str, project: &std::path::Path) -> anyhow::Result<()> {
    let (ws, _) = tokio_tungstenite::connect_async(url).await?;
    let mut c = Client { ws, next: 0 };

    let p = c
        .call(
            "projects.add",
            json!({"path": project.display().to_string()}),
        )
        .await?;
    println!("smoke: project {} at {}", p["name"], p["path"]);
    let t = c
        .call(
            "threads.create",
            json!({"project_id": p["id"], "provider_id": "fake"}),
        )
        .await?;
    let thread = t["id"].as_str().unwrap_or_default().to_owned();
    println!("smoke: thread {thread} on the fake agent");

    let message = "write hello.txt";
    let r = c
        .call(
            "turns.start",
            json!({"thread_id": thread, "input": [{"type": "text", "text": message}]}),
        )
        .await?;
    let turn_id = r["turn_id"].as_str().unwrap_or_default().to_owned();
    println!("smoke: sent {message:?}");

    let deadline = tokio::time::Instant::now() + LIMIT;
    let (turn, items) = loop {
        let got = c.call("threads.get", json!({"thread_id": thread})).await?;
        let turn = got["turns"]
            .as_array()
            .and_then(|ts| ts.iter().find(|t| t["id"] == turn_id.as_str()).cloned());
        if let Some(turn) = turn.filter(|t| t["status"] != "running") {
            break (turn, got["items"].clone());
        }
        if tokio::time::Instant::now() > deadline {
            anyhow::bail!("the turn did not end in time");
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    println!("smoke: turn {}", turn["status"]);
    for item in items.as_array().into_iter().flatten() {
        println!(
            "smoke:   item {} ({})",
            item["kind"]["type"], item["status"]
        );
    }
    if turn["status"] != "completed" {
        anyhow::bail!("the turn ended {}: {}", turn["status"], turn["error"]);
    }

    let diff = c
        .call(
            "checkpoints.diff",
            json!({"thread_id": thread,
                   "from": {"kind": "checkpoint", "id": turn["checkpoint_before"]},
                   "to": {"kind": "checkpoint", "id": turn["checkpoint_after"]}}),
        )
        .await?;
    let files = diff["files"].as_array().cloned().unwrap_or_default();
    println!("smoke: the turn changed {} file(s):", files.len());
    for f in &files {
        println!(
            "--- {} ({}, +{} -{})",
            f["path"].as_str().unwrap_or_default(),
            f["change"].as_str().unwrap_or_default(),
            f["added"],
            f["removed"]
        );
        print!("{}", f["patch"].as_str().unwrap_or("(no patch)\n"));
    }
    if !files.iter().any(|f| f["path"] == "hello.txt") {
        anyhow::bail!("the diff does not show hello.txt");
    }
    if !project.join("hello.txt").is_file() {
        anyhow::bail!("hello.txt is not in the project's folder");
    }
    let _ = c.ws.close(None).await;
    Ok(())
}
