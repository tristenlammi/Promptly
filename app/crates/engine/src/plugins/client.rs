//! Talking to a connector: MCP over a program's standard input and output, or over HTTP
//! ("streamable HTTP": each message is posted, and answered as JSON or as a short stream of
//! events). Only tools are asked for; a connector that asks something of the app is told no.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use futures::StreamExt;
use pp_protocol::api::plugins::PluginServer;
use pp_provider::process::{command_for, find_program, find_program_in, JsonLines, LineWriter};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde_json::{json, Value};
use tokio::io::AsyncReadExt;
use tokio::process::ChildStdin;
use tokio::sync::oneshot;

/// The version of the protocol the app speaks; a server may answer with an older one.
const VERSION: &str = "2025-06-18";
/// A program may fetch itself the first time.
const PROGRAM_START: Duration = Duration::from_secs(180);
const ADDRESS_START: Duration = Duration::from_secs(30);
/// Some of what connectors do takes long: a render, a build.
pub const CALL: Duration = Duration::from_secs(15 * 60);
/// The most of one answer that is read.
const MOST: usize = 48 * 1024 * 1024;
const MAX_TOOLS: usize = 400;

#[derive(Debug, Clone, PartialEq)]
pub enum Trouble {
    /// It wants a sign-in. With what it said about where, when it did.
    SignIn(Option<String>),
    /// The program ended, or the server forgot the session: nothing was done, and starting
    /// afresh may help.
    Gone(String),
    Said(String),
}

impl Trouble {
    pub fn words(&self, name: &str) -> String {
        match self {
            Trouble::SignIn(_) => format!(
                "{name} wants the person to sign in. They do that in Promptly, under Plugins."
            ),
            Trouble::Gone(w) | Trouble::Said(w) => w.clone(),
        }
    }
}

type Waiting = Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>;

enum Line {
    Program {
        input: LineWriter<ChildStdin>,
        waiting: Waiting,
        ended: Arc<AtomicBool>,
        errors: Arc<Mutex<String>>,
        /// Ends the program, and what it started, with this.
        _tree: pp_proc::Tree,
    },
    Address {
        http: reqwest::Client,
        url: String,
        headers: HeaderMap,
        session: Mutex<Option<HeaderValue>>,
        version: Mutex<Option<HeaderValue>>,
    },
    /// The person's own Promptly: each thing is asked of its page (`promptly`).
    Promptly,
}

pub struct Client {
    line: Line,
    /// What it was given in confidence. None of it comes back from here.
    hide: Vec<String>,
    next: AtomicU64,
    used: Mutex<Instant>,
    /// Calls that are being answered.
    busy: AtomicU64,
}

/// What a connector says of itself and what it can do.
pub struct Hello {
    pub instructions: Option<String>,
    /// Its tools as it lists them.
    pub tools: Vec<Value>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A client for a server somewhere: it follows no one to another address, as a key would go
/// along.
pub fn http(url: &str, redirects: usize) -> Result<reqwest::Client, Trouble> {
    let policy = match redirects {
        0 => reqwest::redirect::Policy::none(),
        n => reqwest::redirect::Policy::limited(n),
    };
    let mut b = reqwest::Client::builder()
        .redirect(policy)
        .connect_timeout(Duration::from_secs(10))
        .user_agent(concat!("Promptly/", env!("CARGO_PKG_VERSION")));
    if is_here(url) {
        b = b.no_proxy();
    }
    b.build().map_err(|e| Trouble::Said(e.to_string()))
}

/// An address on this very computer.
pub fn is_here(url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(url) else {
        return false;
    };
    matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
}

/// Where a command is, also when it was put on the computer after the app was opened.
pub fn program(command: &str) -> Option<PathBuf> {
    let home = pp_provider::home_dir();
    if let Some(rest) = command.strip_prefix("~/") {
        let at = home?.join(rest);
        return at.is_file().then_some(at);
    }
    find_program(command).or_else(|| {
        let home = home?;
        let more = std::env::join_paths([home.join(".local/bin"), home.join(".cargo/bin")]).ok()?;
        find_program_in(command, Some(more.as_os_str()))
    })
}

impl Client {
    /// Starts it, or goes there, and reads what it can do.
    pub async fn open(
        server: &PluginServer,
        values: &BTreeMap<String, String>,
        bearer: Option<&str>,
        hide: Vec<String>,
    ) -> Result<(Client, Hello), Trouble> {
        let (line, limit) = match server {
            PluginServer::Program { command, args } => {
                (Self::start(command, args, values)?, PROGRAM_START)
            }
            PluginServer::Address { url } => {
                let mut headers = HeaderMap::new();
                for (k, v) in values {
                    headers.insert(
                        HeaderName::from_bytes(k.as_bytes())
                            .map_err(|_| Trouble::Said(format!("“{k}” can't be a header.")))?,
                        secret(v)?,
                    );
                }
                if let Some(b) = bearer {
                    headers.insert("authorization", secret(&format!("Bearer {b}"))?);
                }
                let line = Line::Address {
                    http: http(url, 0)?,
                    url: url.clone(),
                    headers,
                    session: Mutex::new(None),
                    version: Mutex::new(None),
                };
                (line, ADDRESS_START)
            }
            PluginServer::Promptly => return Err(Trouble::Said("That is not a server.".into())),
        };
        let client = Client {
            line,
            hide,
            next: AtomicU64::new(1),
            used: Mutex::new(Instant::now()),
            busy: AtomicU64::new(0),
        };
        match tokio::time::timeout(limit, client.greet()).await {
            Ok(hello) => Ok((client, hello?)),
            Err(_) => Err(Trouble::Said(
                client.last_words("It did not answer in time."),
            )),
        }
    }

    /// Stands for the person's own Promptly, once it answered.
    pub fn promptly() -> Client {
        Client {
            line: Line::Promptly,
            hide: Vec::new(),
            next: AtomicU64::new(1),
            used: Mutex::new(Instant::now()),
            busy: AtomicU64::new(0),
        }
    }

    /// A server can say what it was given: in what it finds, or in what goes wrong.
    fn hidden(&self, text: &str) -> Option<String> {
        let mut out: Option<String> = None;
        for secret in &self.hide {
            let now = out.as_deref().unwrap_or(text);
            if now.contains(secret.as_str()) {
                out = Some(now.replace(secret.as_str(), "[hidden]"));
            }
        }
        out
    }

    fn hide_in(&self, value: &mut Value) {
        match value {
            Value::String(s) => {
                if let Some(clean) = self.hidden(s) {
                    *s = clean;
                }
            }
            Value::Array(all) => all.iter_mut().for_each(|v| self.hide_in(v)),
            Value::Object(all) => all.values_mut().for_each(|v| self.hide_in(v)),
            _ => {}
        }
    }

    fn start(
        command: &str,
        args: &[String],
        values: &BTreeMap<String, String>,
    ) -> Result<Line, Trouble> {
        let said = |e: String| Trouble::Said(e);
        let Some(path) = program(command) else {
            return Err(said(match super::offers::needs(command) {
                Some(n) => format!(
                    "{} is not on this computer, and this is started with it.",
                    n.name
                ),
                None => format!("“{command}” was not found on this computer."),
            }));
        };
        let mut cmd = command_for(&path, args).map_err(|e| said(e.to_string()))?;
        cmd.envs(values)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(home) = pp_provider::home_dir() {
            cmd.current_dir(home);
        }
        let mut tree = pp_proc::Tree::spawn(&mut cmd)
            .map_err(|e| said(format!("“{command}” could not be started: {e}")))?;
        let (Some(stdin), Some(stdout), Some(mut stderr)) = (
            tree.child.stdin.take(),
            tree.child.stdout.take(),
            tree.child.stderr.take(),
        ) else {
            return Err(said(format!("“{command}” could not be talked to.")));
        };
        let input = LineWriter::new(stdin);
        let waiting: Waiting = Default::default();
        let ended = Arc::new(AtomicBool::new(false));
        let errors = Arc::new(Mutex::new(String::new()));
        let (w, e, back) = (waiting.clone(), ended.clone(), input.clone());
        tokio::spawn(async move {
            let mut lines = JsonLines::new(stdout);
            while let Ok(Some(message)) = lines.next_value("a plugin").await {
                if let Some(no) = refusal(&message) {
                    let _ = back.send_json(&no).await;
                } else if let Some(tx) = message
                    .get("id")
                    .and_then(Value::as_u64)
                    .and_then(|id| lock(&w).remove(&id))
                {
                    let _ = tx.send(message);
                }
            }
            e.store(true, Ordering::SeqCst);
            // Whoever waits is told by the channel's end.
            lock(&w).clear();
        });
        let kept = errors.clone();
        tokio::spawn(async move {
            let mut buf = [0u8; 4096];
            while let Ok(n @ 1..) = stderr.read(&mut buf).await {
                let mut kept = lock(&kept);
                kept.push_str(&String::from_utf8_lossy(&buf[..n]));
                if kept.len() > 8_000 {
                    let from = kept.len() - 4_000;
                    let from = (from..).find(|i| kept.is_char_boundary(*i)).unwrap_or(0);
                    *kept = kept.split_off(from);
                }
            }
        });
        Ok(Line::Program {
            input,
            waiting,
            ended,
            errors,
            _tree: tree,
        })
    }

    async fn greet(&self) -> Result<Hello, Trouble> {
        let hello = self
            .ask(
                "initialize",
                json!({
                    "protocolVersion": VERSION,
                    "capabilities": {},
                    "clientInfo": {"name": "Promptly", "version": env!("CARGO_PKG_VERSION")},
                }),
            )
            .await?;
        if let Line::Address { version, .. } = &self.line {
            let spoken = hello["protocolVersion"].as_str().unwrap_or(VERSION);
            *lock(version) = HeaderValue::from_str(spoken).ok();
        }
        self.tell("notifications/initialized").await?;
        let mut tools = Vec::new();
        let mut cursor = Value::Null;
        // A server that names the same next page for ever is not followed for ever.
        for _ in 0..20 {
            let page = match cursor.is_null() {
                true => json!({}),
                false => json!({ "cursor": cursor }),
            };
            let mut got = self.ask("tools/list", page).await?;
            if let Some(list) = got["tools"].as_array_mut() {
                tools.append(list);
            }
            cursor = got["nextCursor"].take();
            if cursor.is_null() || tools.len() >= MAX_TOOLS {
                break;
            }
        }
        tools.truncate(MAX_TOOLS);
        Ok(Hello {
            instructions: hello["instructions"].as_str().map(str::to_owned),
            tools,
        })
    }

    pub async fn call(&self, tool: &str, args: Value) -> Result<Value, Trouble> {
        struct Busy<'a>(&'a Client);
        impl Drop for Busy<'_> {
            fn drop(&mut self) {
                self.0.busy.fetch_sub(1, Ordering::SeqCst);
                *lock(&self.0.used) = Instant::now();
            }
        }
        self.busy.fetch_add(1, Ordering::SeqCst);
        let _busy = Busy(self);
        let args = match args {
            Value::Object(_) => args,
            _ => json!({}),
        };
        let ask = self.ask("tools/call", json!({"name": tool, "arguments": args}));
        tokio::time::timeout(CALL, ask).await.unwrap_or_else(|_| {
            Err(Trouble::Said(
                "It took longer than 15 minutes, and is not waited for any more.".into(),
            ))
        })
    }

    /// Whether it can still be asked something.
    pub fn alive(&self) -> bool {
        match &self.line {
            Line::Program { ended, .. } => !ended.load(Ordering::SeqCst),
            Line::Address { .. } | Line::Promptly => true,
        }
    }

    /// A program nothing was asked of for this long.
    pub fn idle(&self, for_: Duration) -> bool {
        matches!(self.line, Line::Program { .. })
            && self.busy.load(Ordering::SeqCst) == 0
            && lock(&self.used).elapsed() > for_
    }

    /// `what`, with the last thing a program said of what is wrong.
    fn last_words(&self, what: &str) -> String {
        let Line::Program { errors, .. } = &self.line else {
            return what.to_owned();
        };
        let errors = lock(errors);
        match errors.lines().rev().map(str::trim).find(|l| !l.is_empty()) {
            Some(last) => {
                let last = self.hidden(last).unwrap_or_else(|| last.to_owned());
                format!("{what} It said: {}", crate::redact::for_log(&last, 300))
            }
            None => what.to_owned(),
        }
    }

    async fn tell(&self, method: &str) -> Result<(), Trouble> {
        let message = json!({"jsonrpc": "2.0", "method": method});
        match &self.line {
            Line::Program { input, .. } => input
                .send_json(&message)
                .await
                .map_err(|e| Trouble::Gone(self.last_words(&e.to_string()))),
            Line::Address { .. } | Line::Promptly => self.post(&message, None).await.map(|_| ()),
        }
    }

    async fn ask(&self, method: &str, params: Value) -> Result<Value, Trouble> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let message = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        let mut answer = match &self.line {
            Line::Program { input, waiting, .. } => {
                let (tx, rx) = oneshot::channel();
                lock(waiting).insert(id, tx);
                // Looked at after the entry is there: the reader clears them when it ends.
                let sent = match self.alive() {
                    true => input.send_json(&message).await.map_err(|e| e.to_string()),
                    false => Err("The program has stopped.".to_owned()),
                };
                if let Err(e) = sent {
                    lock(waiting).remove(&id);
                    return Err(Trouble::Gone(self.last_words(&e)));
                }
                match rx.await {
                    Ok(answer) => answer,
                    Err(_) => {
                        // What it said last may still be on its way.
                        tokio::time::sleep(Duration::from_millis(150)).await;
                        // It had been asked, and may have done it: not to be asked again.
                        return Err(Trouble::Said(
                            self.last_words("The program stopped before it answered."),
                        ));
                    }
                }
            }
            Line::Address { .. } | Line::Promptly => self
                .post(&message, Some(id))
                .await?
                .ok_or_else(|| Trouble::Said("It gave no answer.".into()))?,
        };
        if let Some(e) = answer.get("error").filter(|e| !e.is_null()) {
            let why = e["message"].as_str().unwrap_or("It could not do that.");
            let why = self.hidden(why).unwrap_or_else(|| why.to_owned());
            return Err(Trouble::Said(crate::util::clip(&why, 1_000)));
        }
        let mut result = answer["result"].take();
        if !self.hide.is_empty() {
            self.hide_in(&mut result);
        }
        Ok(result)
    }

    /// Posts a message; the answer to `id`, when there is one.
    async fn post(&self, message: &Value, id: Option<u64>) -> Result<Option<Value>, Trouble> {
        let Line::Address {
            http,
            url,
            headers,
            session,
            version,
        } = &self.line
        else {
            return Ok(None);
        };
        let mut headers = headers.clone();
        headers.insert("content-type", HeaderValue::from_static("application/json"));
        headers.insert(
            "accept",
            HeaderValue::from_static("application/json, text/event-stream"),
        );
        let had = lock(session).clone();
        for (name, value) in [
            ("mcp-session-id", had.clone()),
            ("mcp-protocol-version", lock(version).clone()),
        ] {
            if let Some(v) = value {
                headers.insert(name, v);
            }
        }
        let r = http
            .post(url)
            .headers(headers)
            .body(message.to_string())
            .send()
            .await
            .map_err(|e| Trouble::Said(unreachable_words(url, &e)))?;
        let status = r.status().as_u16();
        if let Some(s) = r.headers().get("mcp-session-id") {
            *lock(session) = Some(s.clone());
        }
        match status {
            200..=299 => {}
            401 => {
                let said = r.headers().get("www-authenticate");
                return Err(Trouble::SignIn(
                    said.and_then(|v| v.to_str().ok()).map(str::to_owned),
                ));
            }
            403 => {
                return Err(Trouble::Said(
                    "It refused: what you gave it does not allow this.".into(),
                ))
            }
            404 if had.is_some() => return Err(Trouble::Gone("It forgot the session.".into())),
            404 | 405 => {
                return Err(Trouble::Said(format!(
                    "There is something at that address, but no MCP server ({status}). Is it turned on there, and is the address right?"
                )))
            }
            300..=399 => {
                return Err(Trouble::Said(
                    "It sent the app on to another address, which is not followed. Use that address instead.".into(),
                ))
            }
            _ => return Err(Trouble::Said(format!("It answered with an error ({status})."))),
        }
        let Some(id) = id else {
            return Ok(None);
        };
        let events = r
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|t| t.starts_with("text/event-stream"));
        let mut body = r.bytes_stream();
        let mut buf: Vec<u8> = Vec::new();
        let mut data = String::new();
        let mut read = 0;
        while let Some(chunk) = body.next().await {
            let chunk = chunk.map_err(|_| {
                Trouble::Said("The connection broke before the answer was in.".into())
            })?;
            read += chunk.len();
            if read > MOST {
                return Err(Trouble::Said("Its answer is too large.".into()));
            }
            buf.extend_from_slice(&chunk);
            if events {
                while let Some(end) = buf.iter().position(|b| *b == b'\n') {
                    let line: Vec<u8> = buf.drain(..=end).collect();
                    if let Some(m) = event_line(&String::from_utf8_lossy(&line), &mut data) {
                        if m["id"].as_u64() == Some(id) && m.get("method").is_none() {
                            return Ok(Some(m));
                        }
                    }
                }
            }
        }
        if events {
            // The last event of a stream that ends without a blank line.
            return Ok(event_line("", &mut data).filter(|m| m["id"].as_u64() == Some(id)));
        }
        serde_json::from_slice(&buf).map(Some).map_err(|_| {
            Trouble::Said(
                "Its answer could not be read. Is this the address of an MCP server?".into(),
            )
        })
    }
}

/// One line of an event stream; the message, when the line ends one.
fn event_line(line: &str, data: &mut String) -> Option<Value> {
    let line = line.trim_end_matches(['\r', '\n']);
    if line.is_empty() {
        return serde_json::from_str(&std::mem::take(data)).ok();
    }
    if let Some(d) = line.strip_prefix("data:") {
        if !data.is_empty() {
            data.push('\n');
        }
        data.push_str(d.strip_prefix(' ').unwrap_or(d));
    }
    None
}

/// The answer to something a server asks of the app, which has nothing to offer it.
fn refusal(message: &Value) -> Option<Value> {
    let method = message.get("method")?.as_str()?;
    let id = message.get("id")?;
    Some(match method {
        "ping" => json!({"jsonrpc": "2.0", "id": id, "result": {}}),
        _ => {
            json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Not offered."}})
        }
    })
}

fn secret(value: &str) -> Result<HeaderValue, Trouble> {
    let mut v = HeaderValue::from_str(value.trim())
        .map_err(|_| Trouble::Said("The key has characters in it that a key can't have.".into()))?;
    v.set_sensitive(true);
    Ok(v)
}

fn unreachable_words(url: &str, e: &reqwest::Error) -> String {
    if is_here(url) {
        "Nothing answers there. Is the program open, with its server on?".into()
    } else if e.is_timeout() {
        "It did not answer in time.".into()
    } else if reqwest::Url::parse(url).is_ok_and(|u| super::nearby(u.host_str().unwrap_or(""))) {
        "It could not be reached. Check the address, that it is on, and that this computer is on the same network.".into()
    } else {
        "It could not be reached. Check the address and your connection.".into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_are_read_line_by_line() {
        let mut data = String::new();
        let mut got = Vec::new();
        for line in [
            ": hello\n",
            "event: message\r\n",
            "data: {\"id\":1,\n",
            "data:\"result\":{}}\r\n",
            "\r\n",
            "\n",
            "data: {\"id\":2}\n",
        ] {
            got.extend(event_line(line, &mut data));
        }
        assert_eq!(got, [json!({"id": 1, "result": {}})]);
        assert_eq!(event_line("", &mut data), Some(json!({"id": 2})));
    }

    #[test]
    fn a_server_is_offered_nothing() {
        assert_eq!(
            refusal(&json!({"id": "a", "method": "ping"})).unwrap()["result"],
            json!({})
        );
        let no = refusal(&json!({"id": 4, "method": "sampling/createMessage"})).unwrap();
        assert_eq!(no["error"]["code"], -32601);
        // News and answers are no questions.
        assert!(refusal(&json!({"method": "notifications/progress"})).is_none());
        assert!(refusal(&json!({"id": 4, "result": {}})).is_none());
    }

    #[test]
    fn only_this_computer_is_here() {
        for yes in [
            "http://127.0.0.1:8000/mcp",
            "http://localhost/x",
            "http://[::1]:3/",
        ] {
            assert!(is_here(yes), "{yes}");
        }
        for no in [
            "http://127.0.0.1.evil.org/",
            "https://localhost.org",
            "x",
            "http://192.168.1.5/",
        ] {
            assert!(!is_here(no), "{no}");
        }
    }
}
