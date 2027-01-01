//! What the engine's integration tests share: a scripted provider, a WebSocket client, and
//! starting the real engine on port 0 in a temporary folder.
#![allow(dead_code)]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use pp_engine::{EngineConfig, Running, Tuning};
use pp_protocol::api::providers::ProviderInfo;
use pp_protocol::timeline::{
    Answer, ApprovalDecision, ApprovalRequest, DeltaField, InputPart, ItemKind, ItemStatus,
    Question,
};
use pp_protocol::{ApiError, EventFrame, ResponseFrame, Usage};
use pp_provider::{
    AgentEvent, AgentItem, AgentSession, EventSink, Provider, ProviderError, SessionConfig,
    TurnInput, TurnOutcome,
};
use pp_providers::Registry;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, Notify};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

pub const TOKEN: &str = "test-token-0123456789";
/// How long a test waits for something before it calls it hung. Only a hang detector: what
/// it waits for includes real work (git staging a saved point before and after every turn),
/// which on a loaded machine can take seconds, so it is never a measure of speed. A test
/// that claims something is quick compares with the time the thing would take otherwise.
pub const WAIT: Duration = Duration::from_secs(60);

// ---- the scripted provider ------------------------------------------------------------------

/// What every session of the scripted provider saw.
#[derive(Default)]
pub struct Seen {
    /// `SessionConfig::resume` of each session, in order.
    pub resumes: Vec<Option<String>>,
    pub closes: u32,
    pub interrupts: u32,
    /// The text of each message taken in by `steer`.
    pub steered: Vec<String>,
}

/// An agent that does what the first word of each message says:
///
/// * `hello`: says "Hello" in two pieces, reports usage, finishes.
/// * `approve`: asks leave to run `ls`; finishes when answered.
/// * `ask`: asks a question; says the answer back and finishes.
/// * `hang`: starts saying something and waits; stops when interrupted.
/// * `deaf`: starts saying something; never answers an interrupt.
/// * `die`: starts saying something, then the program ends with an error (no
///   `TurnCompleted`).
/// * `refuse`: refuses the message.
///
/// While a `hang` turn runs, `steer` takes a message in (and says it back); at any other time
/// it says it cannot. With `slow_start` set, starting a session takes a minute.
#[derive(Clone, Default)]
pub struct ScriptProvider {
    pub seen: Arc<Mutex<Seen>>,
    pub slow_start: Arc<std::sync::atomic::AtomicBool>,
    /// Sessions say a note typed with a denial must reach them as a message of the person's.
    pub notes_as_messages: Arc<std::sync::atomic::AtomicBool>,
}

impl ScriptProvider {
    pub fn resumes(&self) -> Vec<Option<String>> {
        self.seen.lock().unwrap().resumes.clone()
    }
}

#[async_trait::async_trait]
impl Provider for ScriptProvider {
    fn id(&self) -> &str {
        "script"
    }

    async fn probe(&self) -> ProviderInfo {
        let mut info = pp_provider::not_installed("script", "Script");
        info.installed = true;
        info
    }

    async fn start_session(
        &self,
        config: SessionConfig,
        events: EventSink,
    ) -> Result<Box<dyn AgentSession>, ProviderError> {
        if self.slow_start.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
        self.seen
            .lock()
            .unwrap()
            .resumes
            .push(config.resume.clone());
        Ok(Box::new(ScriptSession {
            sink: events,
            seen: self.seen.clone(),
            counter: AtomicU32::new(0),
            waiting: Mutex::new(None),
            notes_as_messages: self.notes_as_messages.load(Ordering::SeqCst),
        }))
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Waiting {
    Approval,
    Question,
    Hang,
    Deaf,
}

struct ScriptSession {
    sink: EventSink,
    seen: Arc<Mutex<Seen>>,
    counter: AtomicU32,
    waiting: Mutex<Option<Waiting>>,
    notes_as_messages: bool,
}

impl ScriptSession {
    fn send(&self, e: AgentEvent) {
        let _ = self.sink.send(e);
    }
    fn next_id(&self) -> String {
        format!("a{}", self.counter.fetch_add(1, Ordering::SeqCst))
    }
    fn message(&self, id: &str, text: &str, status: ItemStatus) -> AgentItem {
        AgentItem {
            id: id.into(),
            parent_id: None,
            status,
            kind: ItemKind::AssistantMessage { text: text.into() },
        }
    }
    fn say(&self, text: &str) {
        let id = self.next_id();
        self.send(AgentEvent::ItemStarted {
            item: self.message(&id, "", ItemStatus::InProgress),
        });
        let (a, b) = text.split_at(text.len() / 2);
        for piece in [a, b] {
            self.send(AgentEvent::ItemDelta {
                item_id: id.clone(),
                field: DeltaField::Text,
                text: piece.into(),
            });
        }
        self.send(AgentEvent::ItemCompleted {
            item: self.message(&id, text, ItemStatus::Completed),
        });
    }
    fn done(&self, outcome: TurnOutcome) {
        *self.waiting.lock().unwrap() = None;
        self.send(AgentEvent::TurnCompleted { outcome });
    }
}

#[async_trait::async_trait]
impl AgentSession for ScriptSession {
    fn denial_note_needs_a_message(&self) -> bool {
        self.notes_as_messages
    }

    async fn start_turn(&self, input: TurnInput) -> Result<(), ProviderError> {
        let text = input
            .parts
            .iter()
            .find_map(|p| match p {
                InputPart::Text { text } => Some(text.clone()),
                _ => None,
            })
            .unwrap_or_default();
        let word = text.split_whitespace().next().unwrap_or("").to_owned();
        match word.as_str() {
            "hello" => {
                self.send(AgentEvent::SessionStarted {
                    resume: Some("resume-1".into()),
                    model: None,
                });
                self.say("Hello");
                self.send(AgentEvent::Usage(Usage {
                    input_tokens: Some(10),
                    output_tokens: Some(2),
                    ..Default::default()
                }));
                self.done(TurnOutcome::Completed);
            }
            "approve" => {
                *self.waiting.lock().unwrap() = Some(Waiting::Approval);
                self.send(AgentEvent::ApprovalRequested {
                    request_id: "req-1".into(),
                    parent_id: None,
                    request: ApprovalRequest::Command {
                        command: "make install".into(),
                        cwd: None,
                        reason: Some("to look".into()),
                    },
                });
            }
            "ask" => {
                *self.waiting.lock().unwrap() = Some(Waiting::Question);
                self.send(AgentEvent::QuestionAsked {
                    request_id: "q-1".into(),
                    parent_id: None,
                    questions: vec![Question {
                        id: "color".into(),
                        text: "Which colour?".into(),
                        header: None,
                        options: vec![],
                        multi_select: false,
                    }],
                });
            }
            "hang" | "deaf" => {
                *self.waiting.lock().unwrap() = Some(if word == "hang" {
                    Waiting::Hang
                } else {
                    Waiting::Deaf
                });
                let id = self.next_id();
                self.send(AgentEvent::ItemStarted {
                    item: self.message(&id, "", ItemStatus::InProgress),
                });
                self.send(AgentEvent::ItemDelta {
                    item_id: id,
                    field: DeltaField::Text,
                    text: "Working".into(),
                });
            }
            "die" => {
                self.send(AgentEvent::SessionStarted {
                    resume: Some("resume-die".into()),
                    model: None,
                });
                let id = self.next_id();
                self.send(AgentEvent::ItemStarted {
                    item: self.message(&id, "", ItemStatus::InProgress),
                });
                self.send(AgentEvent::Closed {
                    error: Some("The agent crashed.".into()),
                });
            }
            "refuse" => return Err(ProviderError::Failed("No credit left.".into())),
            _ => {
                self.say("I don't know that one.");
                self.done(TurnOutcome::Completed);
            }
        }
        Ok(())
    }

    async fn steer(&self, input: TurnInput) -> Result<bool, ProviderError> {
        if *self.waiting.lock().unwrap() != Some(Waiting::Hang) {
            return Ok(false);
        }
        let text = input
            .parts
            .iter()
            .find_map(|p| match p {
                InputPart::Text { text } => Some(text.clone()),
                _ => None,
            })
            .unwrap_or_default();
        self.seen.lock().unwrap().steered.push(text.clone());
        self.say(&format!("Steered: {text}"));
        Ok(true)
    }

    async fn interrupt(&self) -> Result<(), ProviderError> {
        self.seen.lock().unwrap().interrupts += 1;
        let waiting = *self.waiting.lock().unwrap();
        match waiting {
            Some(Waiting::Deaf) => std::future::pending().await,
            Some(_) => self.done(TurnOutcome::Interrupted),
            None => {}
        }
        Ok(())
    }

    async fn approve(
        &self,
        request_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), ProviderError> {
        assert_eq!(request_id, "req-1");
        if decision == ApprovalDecision::Approve {
            let id = self.next_id();
            let item = |status, output: &str| AgentItem {
                id: id.clone(),
                parent_id: None,
                status,
                kind: ItemKind::Command {
                    command: "make install".into(),
                    cwd: None,
                    output: output.into(),
                    exit_code: None,
                    duration_ms: None,
                },
            };
            self.send(AgentEvent::ItemStarted {
                item: item(ItemStatus::InProgress, ""),
            });
            self.send(AgentEvent::ItemDelta {
                item_id: id.clone(),
                field: DeltaField::Output,
                text: "a.txt\n".into(),
            });
            self.send(AgentEvent::ItemCompleted {
                item: item(ItemStatus::Completed, "a.txt\n"),
            });
        }
        self.done(TurnOutcome::Completed);
        Ok(())
    }

    async fn answer(&self, request_id: &str, answers: Vec<Answer>) -> Result<(), ProviderError> {
        assert_eq!(request_id, "q-1");
        let said = answers
            .first()
            .and_then(|a| a.values.first())
            .cloned()
            .unwrap_or_default();
        self.say(&format!("You said {said}"));
        self.done(TurnOutcome::Completed);
        Ok(())
    }

    async fn close(&self) {
        self.seen.lock().unwrap().closes += 1;
    }
}

// ---- the engine -----------------------------------------------------------------------------

pub fn tuning() -> Tuning {
    Tuning {
        interrupt_grace: Duration::from_secs(1),
        delta_flush: Duration::from_millis(100),
        session_start: Duration::from_secs(5),
        provider_call: Duration::from_secs(5),
        home: None,
        ..Tuning::default()
    }
}

pub async fn start(data_dir: &Path, provider: &ScriptProvider) -> Running {
    start_with(data_dir, provider, tuning(), None).await
}

pub async fn start_with(
    data_dir: &Path,
    provider: &ScriptProvider,
    tuning: Tuning,
    ui_dir: Option<PathBuf>,
) -> Running {
    pp_engine::start_tuned(
        EngineConfig {
            data_dir: data_dir.to_path_buf(),
            port: 0,
            token: Some(TOKEN.into()),
            providers: Registry::new(vec![Arc::new(provider.clone())]),
            ui_dir,
        },
        tuning,
    )
    .await
    .expect("the engine starts")
}

/// The real engine with the real areas and the fake agent (`FakeProvider::instant`).
pub async fn start_fake(data_dir: &Path, tuning: Tuning) -> Running {
    pp_engine::start_tuned(
        EngineConfig {
            data_dir: data_dir.to_path_buf(),
            port: 0,
            token: Some(TOKEN.into()),
            providers: Registry::new(vec![Arc::new(pp_provider_fake::FakeProvider::instant())]),
            ui_dir: None,
        },
        tuning,
    )
    .await
    .expect("the engine starts")
}

/// Run the `git` program in `dir`; panics if it fails. Test repositories only.
pub fn git(dir: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.autocrlf=false",
        ])
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git runs");
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// Make `dir` a repository on `main` with one commit holding `README.md`.
pub fn make_repo(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q", "-b", "main"]);
    std::fs::write(
        dir.join("README.md"),
        "# Test\n\nA repository for a test.\n",
    )
    .unwrap();
    git(dir, &["add", "README.md"]);
    git(dir, &["commit", "-q", "-m", "first"]);
}

/// Text of a file with `\r\n` read as `\n`.
pub fn read_text(path: &Path) -> String {
    std::fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("{} can't be read: {e}", path.display()))
        .replace("\r\n", "\n")
}

/// A temporary folder with a data folder and a project folder in it.
pub struct Dirs {
    pub root: tempfile::TempDir,
}

impl Dirs {
    pub fn new() -> Self {
        // A Mac's temporary folder lies behind a link, and the engine answers with real paths.
        #[cfg(unix)]
        let root = tempfile::tempdir_in(std::env::temp_dir().canonicalize().unwrap()).unwrap();
        #[cfg(windows)]
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("project")).unwrap();
        Self { root }
    }
    pub fn data(&self) -> PathBuf {
        self.root.path().join("data")
    }
    pub fn project(&self) -> PathBuf {
        self.root.path().join("project")
    }
}

// ---- the client -----------------------------------------------------------------------------

pub struct Client {
    out: mpsc::UnboundedSender<Message>,
    pending: Arc<Mutex<HashMap<u32, oneshot::Sender<ResponseFrame>>>>,
    events: Arc<Mutex<Vec<EventFrame>>>,
    arrived: Arc<Notify>,
    next: AtomicU32,
}

pub type Refusal = tokio_tungstenite::tungstenite::Error;

pub async fn try_connect(url: &str, origin: Option<&str>) -> Result<Client, Refusal> {
    let mut request = url.into_client_request()?;
    if let Some(o) = origin {
        request.headers_mut().insert("Origin", o.parse().unwrap());
    }
    let (ws, _) = tokio_tungstenite::connect_async(request).await?;
    let (mut sink, mut stream) = ws.split();
    let (out, mut out_rx) = mpsc::unbounded_channel::<Message>();
    tokio::spawn(async move {
        while let Some(m) = out_rx.recv().await {
            if sink.send(m).await.is_err() {
                break;
            }
        }
    });
    let pending: Arc<Mutex<HashMap<u32, oneshot::Sender<ResponseFrame>>>> = Default::default();
    let events: Arc<Mutex<Vec<EventFrame>>> = Default::default();
    let arrived = Arc::new(Notify::new());
    {
        let (pending, events, arrived) = (pending.clone(), events.clone(), arrived.clone());
        tokio::spawn(async move {
            while let Some(Ok(msg)) = stream.next().await {
                let Message::Text(text) = msg else { continue };
                let v: Value = serde_json::from_str(text.as_str()).unwrap();
                if v.get("event").is_some() {
                    events
                        .lock()
                        .unwrap()
                        .push(serde_json::from_value(v).unwrap());
                    arrived.notify_waiters();
                } else {
                    let r: ResponseFrame = serde_json::from_value(v).unwrap();
                    if let Some(tx) = pending.lock().unwrap().remove(&r.id) {
                        let _ = tx.send(r);
                    }
                }
            }
        });
    }
    Ok(Client {
        out,
        pending,
        events,
        arrived,
        next: AtomicU32::new(1),
    })
}

pub async fn connect(running: &Running) -> Client {
    try_connect(&running.ws_url(), None)
        .await
        .expect("connects")
}

impl Client {
    pub async fn call(&self, method: &str, params: Value) -> Result<Value, ApiError> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let frame = json!({"id": id, "method": method, "params": params});
        self.send_text(&frame.to_string());
        let r = tokio::time::timeout(WAIT, rx)
            .await
            .unwrap_or_else(|_| panic!("{method} was not answered"))
            .unwrap();
        assert_eq!(r.id, id);
        match (r.result, r.error) {
            (_, Some(e)) => Err(e),
            (Some(v), None) => Ok(v),
            (None, None) => panic!("{method}: an answer with neither result nor error"),
        }
    }

    /// `call` that must succeed.
    pub async fn ok(&self, method: &str, params: Value) -> Value {
        self.call(method, params)
            .await
            .unwrap_or_else(|e| panic!("{method} failed: {e}"))
    }

    /// A raw frame, answered (or not) by id.
    pub fn send_text(&self, text: &str) {
        self.out.send(Message::Text(text.into())).unwrap();
    }

    pub async fn raw_answer(&self, id: u32, text: &str) -> ResponseFrame {
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        self.send_text(text);
        tokio::time::timeout(WAIT, rx).await.unwrap().unwrap()
    }

    /// The first event so far or to come with this name whose data matches.
    pub async fn event(&self, name: &str, matches: impl Fn(&Value) -> bool) -> Value {
        let deadline = tokio::time::Instant::now() + WAIT;
        loop {
            let notified = self.arrived.notified();
            if let Some(e) = self
                .events
                .lock()
                .unwrap()
                .iter()
                .find(|e| e.event == name && matches(&e.data))
            {
                return e.data.clone();
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                panic!(
                    "no {name} event came that matched; saw {:#?}",
                    self.events.lock().unwrap()
                );
            }
        }
    }

    /// Every event with this name seen so far.
    pub fn seen(&self, name: &str) -> Vec<Value> {
        self.events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.event == name)
            .map(|e| e.data.clone())
            .collect()
    }

    // ---- shortcuts ----

    pub async fn add_project(&self, path: &Path) -> Value {
        self.ok("projects.add", json!({"path": path.display().to_string()}))
            .await
    }

    pub async fn new_thread(&self, project_id: &str) -> String {
        let t = self
            .ok(
                "threads.create",
                json!({"project_id": project_id, "provider_id": "script"}),
            )
            .await;
        t["id"].as_str().unwrap().to_owned()
    }

    pub async fn send(&self, thread_id: &str, text: &str) -> Value {
        self.ok(
            "turns.start",
            json!({"thread_id": thread_id, "input": [{"type": "text", "text": text}]}),
        )
        .await
    }

    /// Wait for a turn to end; answers it.
    pub async fn turn_ended(&self, turn_id: &str) -> Value {
        let id = turn_id.to_owned();
        self.event("thread.turn", move |d| {
            d["turn"]["id"] == id.as_str() && d["turn"]["status"] != "running"
        })
        .await["turn"]
            .clone()
    }

    /// `threads.get`.
    pub async fn get(&self, thread_id: &str) -> Value {
        self.ok("threads.get", json!({"thread_id": thread_id}))
            .await
    }

    /// A thread on the fake agent; `extra` is laid over the params (`workspace`, `access`).
    pub async fn fake_thread(&self, project_id: &str, extra: Value) -> Value {
        let mut params = json!({"project_id": project_id, "provider_id": "fake"});
        if let (Some(p), Some(e)) = (params.as_object_mut(), extra.as_object()) {
            for (k, v) in e {
                p.insert(k.clone(), v.clone());
            }
        }
        self.ok("threads.create", params).await
    }

    /// Send a message and wait for its turn to end; answers the turn.
    pub async fn turn(&self, thread_id: &str, text: &str) -> Value {
        let r = self.send(thread_id, text).await;
        assert_eq!(r["queued"], false, "{text}: queued");
        self.turn_ended(r["turn_id"].as_str().unwrap()).await
    }

    /// The items of one turn, in order.
    pub async fn items_of(&self, thread_id: &str, turn_id: &str) -> Vec<Value> {
        self.get(thread_id).await["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| i["turn_id"] == turn_id)
            .cloned()
            .collect()
    }

    /// Wait for an approval or a question (`kind`) of the thread to be open; answers its
    /// request id.
    pub async fn open_request(&self, thread_id: &str, kind: &str) -> String {
        let deadline = tokio::time::Instant::now() + WAIT;
        loop {
            let got = self.get(thread_id).await;
            let found = got["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|i| i["kind"]["type"] == kind && i["status"] == "in_progress");
            if let Some(item) = found {
                return item["kind"]["request_id"].as_str().unwrap().to_owned();
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "no open {kind} came; items: {:#}",
                got["items"]
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Wait until an item of this type is in progress in the thread; answers it.
    pub async fn item_in_progress(&self, thread_id: &str, kind: &str) -> Value {
        let (thread, kind) = (thread_id.to_owned(), kind.to_owned());
        self.event("thread.item", move |d| {
            d["thread_id"] == thread.as_str()
                && d["item"]["kind"]["type"] == kind.as_str()
                && d["item"]["status"] == "in_progress"
        })
        .await["item"]
            .clone()
    }

    pub async fn thread_status(&self, thread_id: &str, status: &str) -> Value {
        let (id, status) = (thread_id.to_owned(), status.to_owned());
        self.event("thread.updated", move |d| {
            d["id"] == id.as_str() && d["status"] == status.as_str()
        })
        .await
    }
}

/// A project and a thread on the scripted provider, ready for turns.
pub async fn thread_ready(client: &Client, dirs: &Dirs) -> String {
    let project = client.add_project(&dirs.project()).await;
    client.new_thread(project["id"].as_str().unwrap()).await
}

/// Where a thread's agent reaches the team's tools, and what it signs in with.
pub fn team_door(dirs: &Dirs, thread: &str) -> (reqwest::Client, String, String) {
    let file = dirs
        .data()
        .join("agent-tools")
        .join(format!("{thread}.json"));
    let config: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    let server = &config["mcpServers"]["team"];
    (
        reqwest::Client::builder().no_proxy().build().unwrap(),
        server["url"].as_str().unwrap().to_owned(),
        server["headers"]["Authorization"]
            .as_str()
            .unwrap()
            .to_owned(),
    )
}

/// Call one of the team's tools as the thread's agent would. Answers whether it failed, and
/// what it said.
pub async fn team_tool(
    door: &(reqwest::Client, String, String),
    name: &str,
    args: Value,
) -> (bool, String) {
    let said = door
        .0
        .post(&door.1)
        .header("authorization", &door.2)
        .header("content-type", "application/json")
        .body(
            json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}})
                .to_string(),
        )
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    let done: Value = serde_json::from_str(&said).unwrap();
    (
        done["result"]["isError"].as_bool().unwrap(),
        done["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_owned(),
    )
}
