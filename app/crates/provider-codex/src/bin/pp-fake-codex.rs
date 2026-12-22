//! A stand-in for `codex app-server`, for this crate's tests only. It plays one transcript
//! from `tests/fixtures/` (named by the `PP_FAKE_CODEX_SCRIPT` environment variable) over
//! standard input and output, so the real session code (process, JSON-RPC, approvals,
//! interrupt, shutdown) runs without Codex.
//!
//! The transcript is one JSON object per line; `#` lines are comments:
//!
//! * `{"from":"client","msg":{..}}`: wait for the client's next message and check it against
//!   `msg`: every member given must be there with the same value (`"$any"` matches anything;
//!   members not given are not checked). A mismatch is written to standard error and the
//!   program exits with code 3, which the session reports as a crash with that text.
//! * `{"from":"server","msg":{..}}`: write `msg`. The string `"$prev"` anywhere in it becomes
//!   the id of the last request the client sent, and `$CWD` in a string becomes the folder
//!   named by `PP_FAKE_CODEX_CWD` (else the working directory).
//! * `{"from":"server","exit":N,"stderr":".."}`: write the text to standard error and exit
//!   with code N (a crash).
//!
//! After the last line it waits for its input to close, then exits. It gives up by itself
//! after two minutes. `--version` prints a version and exits.

use std::io::{BufRead, Write};
use std::time::Duration;

use serde_json::Value;

fn main() {
    if std::env::args().any(|a| a == "--version") {
        println!("codex-cli 0.0.0-fake");
        return;
    }
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(120));
        eprintln!("pp-fake-codex: gave up after two minutes");
        std::process::exit(9);
    });
    let Ok(path) = std::env::var("PP_FAKE_CODEX_SCRIPT") else {
        eprintln!("pp-fake-codex: PP_FAKE_CODEX_SCRIPT is not set");
        std::process::exit(2);
    };
    let steps = load(std::path::Path::new(&path), 0);

    let stdin = std::io::stdin();
    let mut input = stdin.lock().lines();
    let mut out = std::io::stdout();
    let mut prev_id = Value::Null;
    let cwd = std::env::var("PP_FAKE_CODEX_CWD").unwrap_or_else(|_| {
        std::env::current_dir()
            .map(|d| d.to_string_lossy().into_owned())
            .unwrap_or_default()
    });

    for (n, step) in steps.into_iter().enumerate() {
        match step.get("from").and_then(Value::as_str) {
            Some("client") => {
                let expected = step.get("msg").cloned().unwrap_or(Value::Null);
                let got = loop {
                    match input.next() {
                        Some(Ok(l)) if l.trim().is_empty() => continue,
                        Some(Ok(l)) => match serde_json::from_str::<Value>(&l) {
                            Ok(v) => break v,
                            Err(e) => fail(&format!(
                                "the client sent a line that is not JSON ({e}): {l}"
                            )),
                        },
                        // The client went away before the transcript ended.
                        _ => std::process::exit(0),
                    }
                };
                if let Err(why) = matches(&expected, &got, "msg") {
                    fail(&format!(
                        "step {}: {why}\nexpected: {expected}\ngot: {got}",
                        n + 1
                    ));
                }
                if got.get("method").is_some() {
                    if let Some(id) = got.get("id") {
                        prev_id = id.clone();
                    }
                }
            }
            Some("server") => {
                if let Some(code) = step.get("exit").and_then(Value::as_i64) {
                    if let Some(text) = step.get("stderr").and_then(Value::as_str) {
                        eprintln!("{text}");
                    }
                    let _ = out.flush();
                    std::process::exit(i32::try_from(code).unwrap_or(1));
                }
                let mut msg = step.get("msg").cloned().unwrap_or(Value::Null);
                substitute(&mut msg, &prev_id, &cwd);
                let _ = writeln!(out, "{msg}");
                let _ = out.flush();
            }
            _ => fail(&format!("step {}: no \"from\"", n + 1)),
        }
    }
    // The transcript is over: wait for the client to close its side.
    for _ in input.by_ref() {}
}

/// The steps of a transcript, with `{"include":"<file>"}` lines (a file beside it) replaced
/// by that file's steps.
fn load(path: &std::path::Path, depth: u32) -> Vec<Value> {
    if depth > 4 {
        fail("includes nest too deep");
    }
    let Ok(text) = std::fs::read_to_string(path) else {
        fail(&format!("cannot read {}", path.display()));
    };
    let mut steps = Vec::new();
    for (n, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let step: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(e) => fail(&format!("{} line {}: {e}", path.display(), n + 1)),
        };
        if let Some(name) = step.get("include").and_then(Value::as_str) {
            let beside = path
                .parent()
                .unwrap_or(std::path::Path::new("."))
                .join(name);
            steps.extend(load(&beside, depth + 1));
        } else {
            steps.push(step);
        }
    }
    steps
}

fn fail(why: &str) -> ! {
    eprintln!("pp-fake-codex: {why}");
    std::process::exit(3);
}

fn matches(expected: &Value, got: &Value, at: &str) -> Result<(), String> {
    match (expected, got) {
        (Value::String(s), _) if s == "$any" => Ok(()),
        (Value::Object(e), Value::Object(g)) => {
            for (k, v) in e {
                match g.get(k) {
                    Some(gv) => matches(v, gv, &format!("{at}.{k}"))?,
                    None if v.is_null() => {}
                    None => return Err(format!("{at}.{k} is missing")),
                }
            }
            Ok(())
        }
        (Value::Array(e), Value::Array(g)) => {
            if e.len() != g.len() {
                return Err(format!("{at} has {} entries, not {}", g.len(), e.len()));
            }
            for (i, (ev, gv)) in e.iter().zip(g).enumerate() {
                matches(ev, gv, &format!("{at}[{i}]"))?;
            }
            Ok(())
        }
        (e, g) if e == g => Ok(()),
        (e, g) => Err(format!("{at} is {g}, not {e}")),
    }
}

fn substitute(v: &mut Value, prev: &Value, cwd: &str) {
    match v {
        Value::String(s) if s == "$prev" => *v = prev.clone(),
        Value::String(s) if s.contains("$CWD") => *s = s.replace("$CWD", cwd),
        Value::Array(a) => a.iter_mut().for_each(|x| substitute(x, prev, cwd)),
        Value::Object(o) => o.values_mut().for_each(|x| substitute(x, prev, cwd)),
        _ => {}
    }
}
