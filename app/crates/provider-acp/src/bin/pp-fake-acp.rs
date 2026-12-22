//! A scripted ACP agent for this crate's end-to-end tests. Not shipped, not for people.
//!
//! `pp-fake-acp <script.json> [<log.jsonl>]`, or `pp-fake-acp --version`.
//!
//! The script is a JSON array of steps, run in order. Every line read from standard input
//! is appended to the log file (if given), so a test can check what the client sent.
//!
//! | Step | What it does |
//! |---|---|
//! | `{"recv": "m", "reply": v}` | Wait for a request or notification with method `m`; answer a request with result `v` (or `"error": {..}`). Without `reply`/`error` a request is held, to be answered by `respond`. |
//! | `{"respond": "m", "result": v}` | Answer the held request `m` (or with `"error"`). |
//! | `{"send": v}` | Write `v` as one line. |
//! | `{"request": {"id": .., "method": .., "params": ..}}` | Send a request to the client. |
//! | `{"await_response": id, "expect": "text"}` | Wait for the client's answer to `id`; with `expect`, exit 4 unless its JSON contains the text. |
//! | `{"sleep_ms": n}` | Pause. |
//! | `{"stderr": "text"}` | Write a line to standard error. |
//! | `{"exit": code}` | End now with that code. |
//!
//! After the last step it waits for standard input to close, then exits 0. If standard
//! input closes while a step waits, it exits 3.

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{json, Value};

fn main() {
    let mut args = std::env::args().skip(1);
    let Some(script_path) = args.next() else {
        eprintln!("pp-fake-acp: no script");
        std::process::exit(2);
    };
    if script_path == "--version" {
        println!("pp-fake-acp 1.0.0");
        return;
    }
    let log_path = args.next();
    let script: Vec<Value> = match std::fs::read_to_string(&script_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
    {
        Some(s) => s,
        None => {
            eprintln!("pp-fake-acp: the script is not a JSON array");
            std::process::exit(2);
        }
    };

    let (tx, rx) = mpsc::channel::<Value>();
    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        let mut log = log_path.and_then(|p| {
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(p)
                .ok()
        });
        for line in stdin.lock().lines() {
            let Ok(line) = line else { break };
            if line.trim().is_empty() {
                continue;
            }
            if let Some(f) = log.as_mut() {
                let _ = writeln!(f, "{line}");
                let _ = f.flush();
            }
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                if tx.send(v).is_err() {
                    break;
                }
            }
        }
    });

    let mut agent = Agent {
        rx,
        held: HashMap::new(),
        responses: HashMap::new(),
    };
    for step in script {
        agent.run(&step);
    }
    // Wait for the client to close our input.
    while agent.rx.recv().is_ok() {}
    std::process::exit(0);
}

struct Agent {
    rx: mpsc::Receiver<Value>,
    /// Requests waiting for `respond`, by method.
    held: HashMap<String, Value>,
    /// Answers the client gave to our requests, by id (as text).
    responses: HashMap<String, Value>,
}

impl Agent {
    fn next(&mut self) -> Value {
        match self.rx.recv() {
            Ok(v) => v,
            Err(_) => std::process::exit(3),
        }
    }

    fn run(&mut self, step: &Value) {
        if let Some(method) = step.get("recv").and_then(Value::as_str) {
            loop {
                let msg = self.next();
                if msg.get("method").and_then(Value::as_str) == Some(method) {
                    if let Some(id) = msg.get("id").cloned() {
                        if let Some(result) = step.get("reply") {
                            send(&json!({"jsonrpc": "2.0", "id": id, "result": result}));
                        } else if let Some(error) = step.get("error") {
                            send(&json!({"jsonrpc": "2.0", "id": id, "error": error}));
                        } else {
                            self.held.insert(method.to_owned(), id);
                        }
                    }
                    return;
                }
                self.keep_response(msg);
            }
        } else if let Some(method) = step.get("respond").and_then(Value::as_str) {
            let Some(id) = self.held.remove(method) else {
                eprintln!("pp-fake-acp: no held request {method}");
                std::process::exit(5);
            };
            if let Some(error) = step.get("error") {
                send(&json!({"jsonrpc": "2.0", "id": id, "error": error}));
            } else {
                let result = step.get("result").cloned().unwrap_or(json!({}));
                send(&json!({"jsonrpc": "2.0", "id": id, "result": result}));
            }
        } else if let Some(v) = step.get("send") {
            send(v);
        } else if let Some(req) = step.get("request") {
            let mut msg = req.clone();
            msg["jsonrpc"] = json!("2.0");
            send(&msg);
        } else if let Some(id) = step.get("await_response") {
            let key = id.to_string();
            let answer = loop {
                if let Some(a) = self.responses.remove(&key) {
                    break a;
                }
                let msg = self.next();
                self.keep_response(msg);
            };
            if let Some(expect) = step.get("expect").and_then(Value::as_str) {
                if !answer.to_string().contains(expect) {
                    eprintln!("pp-fake-acp: answer {answer} does not contain {expect}");
                    std::process::exit(4);
                }
            }
        } else if let Some(ms) = step.get("sleep_ms").and_then(Value::as_u64) {
            std::thread::sleep(Duration::from_millis(ms));
        } else if let Some(text) = step.get("stderr").and_then(Value::as_str) {
            eprintln!("{text}");
        } else if let Some(code) = step.get("exit").and_then(Value::as_i64) {
            let _ = std::io::stdout().flush();
            std::process::exit(code as i32);
        }
    }

    fn keep_response(&mut self, msg: Value) {
        if msg.get("method").is_none() {
            if let Some(id) = msg.get("id") {
                self.responses.insert(id.to_string(), msg.clone());
            }
        }
    }
}

fn send(v: &Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{v}");
    let _ = out.flush();
}
