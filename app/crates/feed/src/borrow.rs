//! The other way round: this computer has no agent of its own, or not the one the person
//! wants, and uses one on another of their computers.
//!
//! A message of the chat beside the browser's pages goes to the person's Promptly server,
//! which asks it on the line their other computer holds ([`crate::line`]). What the agent there
//! says comes back, and so do the tools it wants: those are this computer's own, run here
//! by the same server of tools an agent on this computer would be given. The other computer
//! needs nothing new for it, and nothing on it can be reached.
//!
//! * The connection is dialled from here and opened with a ticket, which Promptly's own page
//!   gets where the person is signed in. Nothing of it is kept.
//! * The agent there remembers nothing between two messages: the conversation is kept here
//!   ([`Talk`]) and sent along each time.
//! * For conversation only. It has no hands for files or programs, so it is no agent for
//!   Projects: the engine and the app offer it nowhere else.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use futures::{SinkExt, StreamExt};
use pp_protocol::api::providers::{AuthState, AuthStatus, Capabilities, ModelInfo, ProviderInfo};
use pp_protocol::timeline::{
    Answer, ApprovalDecision, DeltaField, InputPart, ItemKind, ItemStatus,
};
use pp_protocol::{Effort, Usage};
use pp_provider::{
    AgentEvent, AgentItem, AgentSession, EventSink, Provider, ProviderError, SessionConfig,
    TurnInput, TurnOutcome, GIVEN_TOOLS, OTHER_COMPUTER,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinSet;
use tokio_tungstenite::tungstenite::Message;

use crate::lock;
use crate::there::Places;

const DIAL_LIMIT: Duration = Duration::from_secs(20);
const PING: Duration = Duration::from_secs(25);
const SILENT: Duration = Duration::from_secs(90);
/// Some tools wait for the person's yes.
const TOOL_LIMIT: Duration = Duration::from_secs(19 * 60);
/// What the server takes of one tool's answer, and of a whole conversation with its
/// instructions, in characters. A little is left for what is put around them.
const MOST_RESULT: usize = 190_000;
const MOST_TALK: usize = 300_000;
/// What earlier tools said is of less use later on.
const MOST_OLD_RESULT: usize = 1_500;
/// A conversation nobody went on with is forgotten.
const KEPT: Duration = Duration::from_secs(30 * 24 * 3600);
/// Gives a picture, which cannot be sent there.
const NOT_THERE: &[&str] = &["look"];

const LOST: &str = "The connection to your Promptly server was lost. Send it again in a moment.";
const NONE: &str = "Your other computer isn't connected. Open Promptly there and check that its models are shared with your account.";
const THERE: &str = "You run on another of the person's computers, and reach this browser through your tools. You have no web search of your own: use open with the words to search for. You cannot see pictures: use read.";

/// One of the person's other computers, as the server tells of it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Computer {
    id: String,
    name: String,
    agents: Vec<Agent>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
struct Agent {
    id: String,
    name: String,
    models: Vec<Model>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
struct Model {
    id: String,
    name: String,
    #[serde(default)]
    effort: bool,
}

/// How a connection ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    /// The server has no such thing, or does not let this person: not tried again soon.
    No,
    Lost,
}

struct Shared {
    dir: PathBuf,
    computers: watch::Sender<Vec<Computer>>,
    line: Mutex<Option<mpsc::UnboundedSender<Value>>>,
    /// The server the line goes to.
    server: Mutex<Option<String>>,
    /// Whose projects may be opened from here ([`crate::there`]).
    places: watch::Sender<Places>,
    /// Tickets asked for, by the name each was asked under.
    tickets: Mutex<HashMap<String, oneshot::Sender<String>>>,
    /// The messages being answered, by their ids.
    turns: Mutex<HashMap<String, mpsc::UnboundedSender<Value>>>,
}

/// Cheap to clone; clones are the same.
#[derive(Clone)]
pub struct Borrow {
    shared: Arc<Shared>,
}

impl Borrow {
    /// `dir` is a folder of its own, for the conversations.
    pub fn new(dir: &Path) -> Self {
        forget_old(dir);
        Self {
            shared: Arc::new(Shared {
                dir: dir.to_owned(),
                computers: watch::Sender::new(Vec::new()),
                line: Mutex::default(),
                server: Mutex::default(),
                places: watch::Sender::new(Places::default()),
                tickets: Mutex::default(),
                turns: Mutex::default(),
            }),
        }
    }

    /// The agent there, for the registry.
    pub fn provider(&self) -> Arc<dyn Provider> {
        Arc::new(There(self.shared.clone()))
    }

    /// Wakes when another computer came or went, or offers something else.
    pub fn changes(&self) -> watch::Receiver<Vec<Computer>> {
        self.shared.computers.subscribe()
    }

    pub(crate) fn places(&self) -> watch::Receiver<Places> {
        self.shared.places.subscribe()
    }

    /// Wakes whoever follows them: what is known of one changed.
    pub(crate) fn places_again(&self) {
        self.shared.places.send_modify(|_| {});
    }

    pub(crate) fn server(&self) -> Option<String> {
        lock(&self.shared.server).clone()
    }

    /// The server, and a ticket for one connection there. `None` without a line to it.
    pub(crate) async fn ticket(&self) -> Option<(String, String)> {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let (to, got) = oneshot::channel();
        lock(&self.shared.tickets).insert(id.clone(), to);
        let asked = lock(&self.shared.line)
            .as_ref()
            .is_some_and(|l| l.send(json!({ "t": "ticket", "id": id })).is_ok());
        let ticket = match asked {
            true => match tokio::time::timeout(DIAL_LIMIT, got).await {
                Ok(got) => got.ok(),
                Err(_) => None,
            },
            false => None,
        };
        lock(&self.shared.tickets).remove(&id);
        Some((self.server()?, ticket?))
    }

    pub fn connected(&self) -> bool {
        lock(&self.shared.line).is_some()
    }

    /// Holds one connection to `server` for as long as it lasts. `own`: what the server knows
    /// this computer by when it lends its agents too, so that it is not offered itself.
    pub async fn hold(&self, server: &str, ticket: &str, own: Option<String>) -> Ended {
        *lock(&self.shared.server) = Some(server.to_owned());
        let ended = self.dial(server, ticket, own).await;
        *lock(&self.shared.line) = None;
        lock(&self.shared.tickets).clear();
        self.shared
            .places
            .send_if_modified(|p| std::mem::take(p) != Places::default());
        // Whoever waits is told by the end of what they listen to.
        lock(&self.shared.turns).clear();
        self.shared
            .computers
            .send_if_modified(|c| !std::mem::take(c).is_empty());
        ended
    }

    async fn dial(&self, server: &str, ticket: &str, own: Option<String>) -> Ended {
        let to = format!(
            "{}/api/computer-models/borrow/ws",
            server.replacen("http", "ws", 1)
        );
        let ws = match tokio::time::timeout(DIAL_LIMIT, tokio_tungstenite::connect_async(to)).await
        {
            Ok(Ok((ws, _))) => ws,
            Ok(Err(e)) => {
                tracing::debug!("the person's other computers could not be asked for: {e}");
                return Ended::Lost;
            }
            Err(_) => return Ended::Lost,
        };
        let (mut send, mut receive) = ws.split();
        let hello = json!({ "t": "hello", "ticket": ticket, "link": own });
        if send.send(Message::text(hello.to_string())).await.is_err() {
            return Ended::Lost;
        }
        let (out, mut outgoing) = mpsc::unbounded_channel::<Value>();
        let mut heard = Instant::now();
        let mut ping = tokio::time::interval(PING);
        loop {
            let sent = tokio::select! {
                m = receive.next() => {
                    heard = Instant::now();
                    match m {
                        Some(Ok(Message::Text(t))) => {
                            let msg: Value = serde_json::from_str(&t).unwrap_or_default();
                            match msg["t"].as_str() {
                                Some("welcome") => *lock(&self.shared.line) = Some(out.clone()),
                                Some("offers") => self.offered(&msg["computers"]),
                                Some("places") => {
                                    let mut now: Places = serde_json::from_value(msg).unwrap_or_default();
                                    now.up = true;
                                    self.shared.places.send_if_modified(|p| {
                                        let new = *p != now;
                                        *p = now;
                                        new
                                    });
                                }
                                Some("ticket") => {
                                    let to = msg["id"].as_str().and_then(|id| lock(&self.shared.tickets).remove(id));
                                    if let (Some(to), Some(ticket)) = (to, msg["ticket"].as_str()) {
                                        let _ = to.send(ticket.to_owned());
                                    }
                                }
                                Some("ping") => { let _ = out.send(json!({ "t": "pong" })); }
                                Some("text" | "think" | "call" | "end") => {
                                    let turn = msg["id"].as_str().and_then(|id| lock(&self.shared.turns).get(id).cloned());
                                    if let Some(turn) = turn {
                                        let _ = turn.send(msg);
                                    }
                                }
                                _ => {}
                            }
                            Ok(())
                        }
                        Some(Ok(Message::Close(why))) => {
                            let code = why.map_or(0, |w| u16::from(w.code));
                            return if (4400..4500).contains(&code) { Ended::No } else { Ended::Lost };
                        }
                        Some(Ok(_)) => Ok(()),
                        Some(Err(_)) | None => return Ended::Lost,
                    }
                }
                Some(msg) = outgoing.recv() => send.send(Message::text(msg.to_string())).await,
                _ = ping.tick() => {
                    if heard.elapsed() > SILENT {
                        return Ended::Lost;
                    }
                    send.send(Message::text(json!({ "t": "ping" }).to_string())).await
                }
            };
            if sent.is_err() {
                return Ended::Lost;
            }
        }
    }

    fn offered(&self, computers: &Value) {
        let now: Vec<Computer> = serde_json::from_value(computers.clone()).unwrap_or_default();
        self.shared.computers.send_if_modified(|c| {
            let new = *c != now;
            *c = now;
            new
        });
    }
}

struct There(Arc<Shared>);

fn models(computers: &[Computer]) -> Vec<ModelInfo> {
    let several = computers.len() > 1;
    let mut out: Vec<ModelInfo> = Vec::new();
    for c in computers {
        for a in &c.agents {
            for m in &a.models {
                out.push(ModelInfo {
                    id: format!("{}/{}/{}", c.id, a.id, m.id),
                    name: match several {
                        true => format!("{} · {}", m.name, c.name),
                        false => m.name.clone(),
                    },
                    description: Some(format!("{} on {}", a.name, c.name)),
                    is_default: out.is_empty(),
                    efforts: match m.effort {
                        true => vec![Effort::Low, Effort::Medium, Effort::High],
                        false => Vec::new(),
                    },
                    default_effort: None,
                    images: false,
                });
            }
        }
    }
    out
}

fn no_hands<T>() -> Result<T, ProviderError> {
    Err(ProviderError::Failed(
        "An agent on another computer asks nothing of this one.".into(),
    ))
}

#[async_trait::async_trait]
impl Provider for There {
    fn id(&self) -> &str {
        OTHER_COMPUTER
    }

    async fn probe(&self) -> ProviderInfo {
        let computers = self.0.computers.borrow().clone();
        let agents: Vec<&str> = computers
            .iter()
            .flat_map(|c| c.agents.iter().map(|a| a.name.as_str()))
            .collect();
        ProviderInfo {
            id: OTHER_COMPUTER.into(),
            name: match (computers.as_slice(), agents.as_slice()) {
                ([c], [agent]) => format!("{agent} on {}", c.name),
                ([c], _) => c.name.clone(),
                _ => "Your other computers".into(),
            },
            installed: !computers.is_empty(),
            version: None,
            path: None,
            auth: AuthState {
                status: match computers.is_empty() {
                    true => AuthStatus::SignedOut,
                    false => AuthStatus::SignedIn,
                },
                account: None,
                plan: None,
                method: None,
            },
            models: models(&computers),
            capabilities: Capabilities {
                resume: true,
                interrupt: true,
                agent_preview: true,
                ..Default::default()
            },
            install_hint: None,
            sign_in_hint: None,
            problem: None,
            update: None,
        }
    }

    async fn start_session(
        &self,
        config: SessionConfig,
        events: EventSink,
    ) -> Result<Box<dyn AgentSession>, ProviderError> {
        let failed = |e: &str| ProviderError::Failed(e.to_owned());
        let Some(talk_only) = &config.talk_only else {
            return Err(failed("An agent on another computer can't work on the files of this one. It can only answer in the browser's chat."));
        };
        let system = tokio::fs::read_to_string(&talk_only.instructions)
            .await
            .map_err(|_| failed("The app could not read its own folder."))?;
        let tools = match &config.mcp_config {
            Some(file) => Tools::of(file).await,
            None => None,
        };
        let (name, talk, gone) = match config.resume.filter(|n| plain(n)) {
            Some(n) => match Talk::load(&self.0.dir, &n) {
                Some(talk) => (n, talk, false),
                None => (n, Talk::default(), true),
            },
            None => (
                uuid::Uuid::new_v4().simple().to_string(),
                Talk::default(),
                false,
            ),
        };
        let _ = events.send(AgentEvent::SessionStarted {
            resume: Some(name.clone()),
            model: config.model.clone(),
        });
        if gone {
            let item = AgentItem {
                id: "forgotten".into(),
                parent_id: None,
                status: ItemStatus::Completed,
                kind: ItemKind::Notice {
                    text: "What was said here before is no longer known to the agent.".into(),
                },
            };
            let _ = events.send(AgentEvent::ItemCompleted { item });
        }
        Ok(Box::new(Session {
            at: Arc::new(At {
                shared: self.0.clone(),
                events,
                system: format!("{system}\n\n{THERE}"),
                tools,
                name,
                talk: tokio::sync::Mutex::new(talk),
            }),
            stop: Mutex::default(),
        }))
    }
}

/// A name of a conversation, which becomes a file's.
fn plain(name: &str) -> bool {
    name.len() == 32 && name.bytes().all(|b| b.is_ascii_hexdigit())
}

// ---- a conversation ----------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Said {
    who: Who,
    text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Who {
    Person,
    Agent,
    /// A tool it used, with what it answered.
    Tool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Talk {
    said: Vec<Said>,
}

impl Talk {
    fn load(dir: &Path, name: &str) -> Option<Self> {
        serde_json::from_slice(&std::fs::read(dir.join(format!("{name}.json"))).ok()?).ok()
    }

    fn save(&self, dir: &Path, name: &str) {
        let write = || {
            std::fs::create_dir_all(dir)?;
            let tmp = dir.join(format!("{name}.tmp"));
            std::fs::write(&tmp, serde_json::to_vec(self)?)?;
            std::fs::rename(&tmp, dir.join(format!("{name}.json")))
        };
        if let Err(e) = write() {
            tracing::warn!("a conversation could not be kept: {e}");
        }
    }

    fn add(&mut self, who: Who, text: String) {
        if !text.trim().is_empty() {
            self.said.push(Said { who, text });
        }
    }

    /// All of it for the agent, which knows nothing of it. The oldest goes when it is too long.
    fn prompt(&self) -> String {
        let Some((last, before)) = self.said.split_last() else {
            return String::new();
        };
        if before.is_empty() {
            return clip(&last.text, MOST_TALK).to_owned();
        }
        let mut room = MOST_TALK.saturating_sub(last.text.len());
        let mut turns = Vec::new();
        for s in before.iter().rev() {
            let (who, text) = match s.who {
                Who::Person => ("The person", s.text.as_str()),
                Who::Agent => ("You", s.text.as_str()),
                Who::Tool => ("A tool you used", clip(&s.text, MOST_OLD_RESULT)),
            };
            let turn = format!("<turn from=\"{who}\">\n{text}\n</turn>\n");
            if turn.len() > room {
                turns.push("(What was said before this is left out.)\n".to_owned());
                break;
            }
            room -= turn.len();
            turns.push(turn);
        }
        turns.reverse();
        format!(
            "This conversation so far:\n{}\nThe person's new message, to answer now:\n{}",
            turns.concat(),
            clip(&last.text, MOST_TALK)
        )
    }
}

fn clip(s: &str, most: usize) -> &str {
    let mut at = most.min(s.len());
    while !s.is_char_boundary(at) {
        at -= 1;
    }
    &s[..at]
}

fn forget_old(dir: &Path) {
    let Ok(all) = std::fs::read_dir(dir) else {
        return;
    };
    for f in all.flatten() {
        let name = f.file_name();
        let ours = Path::new(&name)
            .file_stem()
            .is_some_and(|n| plain(&n.to_string_lossy()));
        let old = f
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|at| SystemTime::now().duration_since(at).is_ok_and(|d| d > KEPT));
        if ours && old {
            let _ = std::fs::remove_file(f.path());
        }
    }
}

// ---- this computer's tools ---------------------------------------------------------------

/// The server of tools the engine has for this chat.
#[derive(Clone)]
struct Tools {
    url: String,
    headers: Vec<(String, String)>,
    /// As the other computer is told of them.
    list: Vec<Value>,
}

impl Tools {
    async fn of(file: &Path) -> Option<Self> {
        let config: Value = serde_json::from_slice(&tokio::fs::read(file).await.ok()?).ok()?;
        let server = &config["mcpServers"][GIVEN_TOOLS];
        let headers = server["headers"].as_object();
        let mut tools = Self {
            url: server["url"].as_str()?.to_owned(),
            headers: headers
                .into_iter()
                .flatten()
                .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned())))
                .collect(),
            list: Vec::new(),
        };
        let said = tools
            .ask("tools/list", json!({}), Duration::from_secs(10))
            .await;
        let list = said.ok()?["tools"].as_array().cloned().unwrap_or_default();
        tools.list = list
            .iter()
            .filter(|t| t["name"].as_str().is_some_and(|n| !NOT_THERE.contains(&n)))
            .map(|t| json!({ "name": t["name"], "description": t["description"], "parameters": t["inputSchema"] }))
            .collect();
        Some(tools)
    }

    async fn ask(&self, method: &str, params: Value, limit: Duration) -> Result<Value, String> {
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        let mut request = reqwest::Client::new()
            .post(&self.url)
            .timeout(limit)
            .header("Content-Type", "application/json")
            .body(body.to_string());
        for (k, v) in &self.headers {
            request = request.header(k, v);
        }
        let failed = |e: reqwest::Error| {
            tracing::warn!("a tool of the browser did not answer: {}", e.without_url());
            "The browser did not answer.".to_owned()
        };
        let said = request.send().await.map_err(failed)?;
        let said: Value =
            serde_json::from_str(&said.text().await.map_err(failed)?).unwrap_or_default();
        match said["error"]["message"].as_str() {
            Some(e) => Err(e.to_owned()),
            None => Ok(said["result"].clone()),
        }
    }

    /// What a tool said, and whether it did what it was asked.
    async fn call(&self, name: &str, args: Value) -> (String, bool) {
        if !self.list.iter().any(|t| t["name"] == name) {
            return ("There is no such tool.".into(), false);
        }
        let params = json!({ "name": name, "arguments": args });
        match self.ask("tools/call", params, TOOL_LIMIT).await {
            Err(e) => (e, false),
            Ok(r) => {
                let text: Vec<&str> = r["content"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|c| c["text"].as_str())
                    .collect();
                let text = clip(&text.join("\n"), MOST_RESULT).to_owned();
                (text, r["isError"] != json!(true))
            }
        }
    }
}

// ---- a session ---------------------------------------------------------------------------

struct Session {
    at: Arc<At>,
    stop: Mutex<Option<oneshot::Sender<()>>>,
}

struct At {
    shared: Arc<Shared>,
    events: EventSink,
    system: String,
    tools: Option<Tools>,
    /// The conversation's own, and what it is kept under.
    name: String,
    talk: tokio::sync::Mutex<Talk>,
}

/// Words on their way in: one item until something else comes.
struct Open {
    id: String,
    talk: bool,
    text: String,
}

impl Open {
    fn item(&self, status: ItemStatus) -> AgentItem {
        let text = self.text.clone();
        AgentItem {
            id: self.id.clone(),
            parent_id: None,
            status,
            kind: match self.talk {
                true => ItemKind::AssistantMessage { text },
                false => ItemKind::Reasoning { text },
            },
        }
    }
}

fn tool_item(
    id: &str,
    name: &str,
    input: &Value,
    output: Option<String>,
    status: ItemStatus,
) -> AgentItem {
    AgentItem {
        id: id.to_owned(),
        parent_id: None,
        status,
        kind: ItemKind::Tool {
            name: name.to_owned(),
            server: Some(GIVEN_TOOLS.into()),
            title: None,
            input: input.clone(),
            output,
        },
    }
}

/// What the person wrote, as words. Nothing of this computer's disk is there to be read.
async fn words(parts: &[InputPart]) -> String {
    let mut out = Vec::new();
    for part in parts {
        out.push(match part {
            InputPart::Text { text } => text.clone(),
            InputPart::Image { .. } => "[A picture was attached here. It can't be sent to another computer: say so if it matters.]".into(),
            InputPart::Mention { path } => path.clone(),
            InputPart::File { path, name } => {
                let text = pp_provider::attached::file_as_text(path, name).await;
                match text.contains(path.as_str()) || text.starts_with("[A file") {
                    true => format!("[A file was attached here (\"{name}\"). It can't be sent to another computer: say so if it matters.]"),
                    false => text,
                }
            }
        });
    }
    out.join("\n\n")
}

impl At {
    fn tell(&self, e: AgentEvent) {
        let _ = self.events.send(e);
    }

    fn done(&self, open: &mut Option<Open>, talk: &mut Talk, status: ItemStatus) {
        if let Some(o) = open.take() {
            self.tell(AgentEvent::ItemCompleted {
                item: o.item(status),
            });
            if o.talk {
                talk.add(Who::Agent, o.text);
            }
        }
    }

    async fn turn(&self, input: TurnInput, stop: oneshot::Receiver<()>) {
        let mut talk = self.talk.lock().await;
        talk.add(Who::Person, words(&input.parts).await);
        let id = uuid::Uuid::new_v4().simple().to_string();
        let outcome = match self.asked(&id, &input, &talk) {
            Err(message) => {
                // Not sent: it is not part of what was said.
                talk.said.pop();
                TurnOutcome::Failed { message }
            }
            Ok(heard) => self.listen(&id, heard, &mut talk, stop).await,
        };
        lock(&self.shared.turns).remove(&id);
        talk.save(&self.shared.dir, &self.name);
        self.tell(AgentEvent::TurnCompleted { outcome });
    }

    fn say(&self, msg: Value) -> bool {
        lock(&self.shared.line)
            .as_ref()
            .is_some_and(|l| l.send(msg).is_ok())
    }

    /// Sends the message on its way.
    fn asked(
        &self,
        id: &str,
        input: &TurnInput,
        talk: &Talk,
    ) -> Result<mpsc::UnboundedReceiver<Value>, String> {
        let offered = models(&self.shared.computers.borrow());
        let wanted = input.model.as_deref();
        let model = match wanted {
            Some(w) => offered.iter().find(|m| m.id == w),
            None => offered.iter().find(|m| m.is_default),
        };
        let Some(model) = model else {
            return Err(match offered.is_empty() {
                true => NONE.into(),
                false => "That model isn't offered by your other computer now. Choose another one."
                    .into(),
            });
        };
        let mut at = model.id.splitn(3, '/');
        let mut next = || at.next().unwrap_or_default().to_owned();
        let effort = match input.effort {
            None => None,
            Some(Effort::Low) => Some("low"),
            Some(Effort::Medium) => Some("medium"),
            Some(_) => Some("high"),
        };
        let mut msg = json!({ "t": "ask", "id": id, "computer": next(), "agent": next(), "model": next(),
            "system": self.system, "prompt": talk.prompt(),
            "tools": self.tools.as_ref().map(|t| t.list.clone()).unwrap_or_default() });
        if let Some(e) = effort.filter(|_| !model.efforts.is_empty()) {
            msg["effort"] = json!(e);
        }
        let (turn, heard) = mpsc::unbounded_channel();
        lock(&self.shared.turns).insert(id.to_owned(), turn);
        match self.say(msg) {
            true => Ok(heard),
            false => Err(NONE.into()),
        }
    }

    async fn listen(
        &self,
        id: &str,
        mut heard: mpsc::UnboundedReceiver<Value>,
        talk: &mut Talk,
        mut stop: oneshot::Receiver<()>,
    ) -> TurnOutcome {
        let mut open: Option<Open> = None;
        let mut n = 0u32;
        let mut calls: JoinSet<(String, String, Value, String, bool)> = JoinSet::new();
        let mut under_way: HashMap<String, (String, Value)> = HashMap::new();
        let outcome = loop {
            tokio::select! {
                biased;
                _ = &mut stop => {
                    self.say(json!({ "t": "stop", "id": id }));
                    break TurnOutcome::Interrupted;
                }
                Some(done) = calls.join_next() => {
                    let Ok((item, call, args, text, ok)) = done else { continue };
                    let name = under_way.remove(&item).map(|(n, _)| n).unwrap_or_default();
                    self.say(json!({ "t": "result", "id": id, "call": call, "s": text }));
                    talk.add(Who::Tool, format!("{name} {args}\n{text}"));
                    let status = if ok { ItemStatus::Completed } else { ItemStatus::Failed };
                    self.tell(AgentEvent::ItemCompleted { item: tool_item(&item, &name, &args, Some(text), status) });
                }
                msg = heard.recv() => {
                    let Some(msg) = msg else {
                        break TurnOutcome::Failed { message: LOST.into() };
                    };
                    let kind = msg["t"].as_str().unwrap_or_default();
                    match kind {
                        "text" | "think" => {
                            let s = msg["s"].as_str().unwrap_or_default().to_owned();
                            if open.as_ref().is_some_and(|o| o.talk != (kind == "text")) {
                                self.done(&mut open, talk, ItemStatus::Completed);
                            }
                            let o = match &mut open {
                                Some(o) => o,
                                None => {
                                    n += 1;
                                    let o = Open { id: format!("{id}-{n}"), talk: kind == "text", text: String::new() };
                                    self.tell(AgentEvent::ItemStarted { item: o.item(ItemStatus::InProgress) });
                                    open.insert(o)
                                }
                            };
                            o.text.push_str(&s);
                            self.tell(AgentEvent::ItemDelta { item_id: o.id.clone(), field: DeltaField::Text, text: s });
                        }
                        "call" => {
                            self.done(&mut open, talk, ItemStatus::Completed);
                            n += 1;
                            let item = format!("{id}-{n}");
                            let word = |k: &str| msg[k].as_str().unwrap_or_default().to_owned();
                            let (call, name, args) = (word("call"), word("name"), msg["args"].clone());
                            self.tell(AgentEvent::ItemStarted { item: tool_item(&item, &name, &args, None, ItemStatus::InProgress) });
                            under_way.insert(item.clone(), (name.clone(), args.clone()));
                            let tools = self.tools.clone();
                            calls.spawn(async move {
                                let (text, ok) = match tools {
                                    Some(t) => t.call(&name, args.clone()).await,
                                    None => ("There is no such tool.".to_owned(), false),
                                };
                                (item, call, args, text, ok)
                            });
                        }
                        "end" => {
                            self.tell(AgentEvent::Usage(Usage {
                                input_tokens: msg["in"].as_u64(),
                                output_tokens: msg["out"].as_u64(),
                                ..Default::default()
                            }));
                            break match msg["ok"] == json!(true) {
                                true => TurnOutcome::Completed,
                                false => TurnOutcome::Failed {
                                    message: sentence(msg["error"].as_str().unwrap_or("It stopped.")),
                                },
                            };
                        }
                        _ => {}
                    }
                }
            }
        };
        // Every item that was begun is ended.
        let status = match outcome {
            TurnOutcome::Completed => ItemStatus::Completed,
            _ => ItemStatus::Cancelled,
        };
        self.done(&mut open, talk, status);
        calls.abort_all();
        for (item, (name, args)) in under_way {
            self.tell(AgentEvent::ItemCompleted {
                item: tool_item(&item, &name, &args, None, ItemStatus::Cancelled),
            });
        }
        outcome
    }
}

/// What the other computer says of itself begins in the middle ("it did not start in time").
fn sentence(s: &str) -> String {
    match s.starts_with("it ") || s.starts_with("that agent") || s.starts_with("its ") {
        true => format!(
            "Your other computer couldn't answer: {}.",
            s.trim_end_matches('.')
        ),
        false => s.to_owned(),
    }
}

#[async_trait::async_trait]
impl AgentSession for Session {
    async fn start_turn(&self, input: TurnInput) -> Result<(), ProviderError> {
        let (stop, stopped) = oneshot::channel();
        *lock(&self.stop) = Some(stop);
        let at = self.at.clone();
        tokio::spawn(async move { at.turn(input, stopped).await });
        Ok(())
    }

    async fn interrupt(&self) -> Result<(), ProviderError> {
        if let Some(stop) = lock(&self.stop).take() {
            let _ = stop.send(());
        }
        Ok(())
    }

    async fn approve(&self, _: &str, _: ApprovalDecision) -> Result<(), ProviderError> {
        no_hands()
    }

    async fn answer(&self, _: &str, _: Vec<Answer>) -> Result<(), ProviderError> {
        no_hands()
    }

    async fn close(&self) {
        let _ = self.interrupt().await;
        // It has told how it ended once this can be had.
        let _ = tokio::time::timeout(Duration::from_secs(5), self.at.talk.lock()).await;
    }
}

#[cfg(test)]
#[path = "borrow_tests.rs"]
mod tests;
