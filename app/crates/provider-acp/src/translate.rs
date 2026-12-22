//! The translation of one ACP session, as a state machine with no process and no I/O:
//! JSON-RPC messages from the agent (and the person's actions) in, [`Action`]s out (events
//! for the engine and answers to send back to the agent).
//!
//! # What it promises
//!
//! * Items exist only inside a turn (`begin_turn` .. `end_turn`). An update that would make
//!   an item while no turn runs is logged and skipped; a notice is kept for the next turn.
//! * Every item started is completed by `end_turn`, as `Cancelled` when the turn was
//!   interrupted, `Failed` when it failed. `end_turn` sends exactly one `TurnCompleted` per
//!   `begin_turn`, and answers every permission request still waiting with `cancelled`.
//! * While a session is being loaded (`begin_replay` .. `end_replay`) the history the agent
//!   replays makes no items; only the session's state (commands, modes, options) is kept.
//! * After `closed` nothing more is sent.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use pp_protocol::api::providers::SlashCommand;
use pp_protocol::timeline::{
    ApprovalDecision, DeltaField, ItemKind, ItemStatus, TodoEntry, TodoStatus,
};
use pp_protocol::Usage;
use pp_provider::{AgentEvent, AgentItem, TurnOutcome};
use serde_json::Value;

use crate::jsonrpc::{CallError, RpcError};
use crate::settings::{choose_option, PermissionAnswer, SessionOptions};
use crate::tool::{Category, ToolCall};
use crate::wire::{
    self, codes, parse_or_default, AvailableCommandsUpdate, ConfigOptionUpdate, ContentChunk,
    CurrentModeUpdate, NoticeUpdate, Plan, RequestPermissionRequest, SessionSetup, StopReason,
    ToolCallFields, UsageUpdate,
};

/// The most text kept of one streamed message or thought.
pub const MAX_TEXT_BYTES: usize = 4 * 1024 * 1024;
/// The most tool calls tracked in one turn; more are logged and skipped.
pub const MAX_TOOLS_PER_TURN: usize = 10_000;
/// The most notices kept while no turn runs, and the most slash commands remembered.
const MAX_QUEUED_NOTICES: usize = 20;
const MAX_COMMANDS: usize = 500;
/// The most different unknown kinds of things remembered (to log each once).
const MAX_UNKNOWN_KINDS: usize = 64;

/// Something to do after a message was translated.
#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    /// Send this to the engine.
    Emit(AgentEvent),
    /// Answer a request the agent sent.
    Respond {
        id: Value,
        result: Result<Value, RpcError>,
    },
    /// An `fs/read_text_file` or `fs/write_text_file` to serve (only when the agent's
    /// `client_fs` switch is on).
    ServeFs {
        id: Value,
        method: String,
        params: Value,
    },
}

/// How the agent's answer to `session/prompt` ended the turn.
#[derive(Debug, Clone, PartialEq)]
pub enum PromptEnd {
    Stopped(StopReason),
    Error(CallError),
    /// The program is gone; the sentence says why.
    Lost(String),
}

/// What the translator needs to know about the agent and the session.
#[derive(Debug, Clone)]
pub struct Config {
    /// The agent's name, for sentences.
    pub agent_name: String,
    /// The session's folder; paths inside it are shown relative.
    pub cwd: PathBuf,
    /// Serve `fs/*` requests (the agent's `client_fs` switch).
    pub client_fs: bool,
    /// The sentence for "not signed in", naming the command to run.
    pub not_signed_in: String,
}

#[derive(Debug)]
struct OpenText {
    item_id: String,
    thought: bool,
    message_id: Option<String>,
    text: String,
    cut: bool,
}

#[derive(Debug)]
struct OpenTool {
    call: ToolCall,
    item: AgentItem,
    category: Category,
}

#[derive(Debug)]
struct PendingPermission {
    rpc_id: Value,
    options: Vec<wire::PermissionOption>,
    title: String,
}

#[derive(Debug, Default)]
struct Turn {
    generation: u64,
    cancel_requested: bool,
    todos: Option<AgentItem>,
    tools: HashMap<String, OpenTool>,
    /// Tool ids in the order their items started, to complete them in order.
    tool_order: Vec<String>,
}

/// One session's translation. See the module docs.
pub struct Translator {
    cfg: Config,
    session_id: Option<String>,
    counter: u64,
    generation: u64,
    turn: Option<Turn>,
    text: Option<OpenText>,
    replaying: bool,
    closed: bool,
    permissions: HashMap<String, PendingPermission>,
    options: SessionOptions,
    commands: Vec<SlashCommand>,
    /// The mode we last asked for; a mode change to anything else was the agent's own.
    expected_mode: Option<String>,
    queued_notices: Vec<String>,
    deny_notes: Vec<String>,
    unknown_seen: HashSet<String>,
    /// The session's running cost as the agent last gave it (`usage_update.cost` is the
    /// whole session's), and what it was when the running turn began.
    session_cost: Option<f64>,
    turn_cost_base: Option<f64>,
}

impl Translator {
    pub fn new(cfg: Config) -> Translator {
        Translator {
            cfg,
            session_id: None,
            counter: 0,
            generation: 0,
            turn: None,
            text: None,
            replaying: false,
            closed: false,
            permissions: HashMap::new(),
            options: SessionOptions::default(),
            commands: Vec::new(),
            expected_mode: None,
            queued_notices: Vec::new(),
            deny_notes: Vec::new(),
            unknown_seen: HashSet::new(),
            session_cost: None,
            turn_cost_base: None,
        }
    }

    fn next_id(&mut self, prefix: &str) -> String {
        self.counter += 1;
        format!("{prefix}-{}", self.counter)
    }

    fn log_once(&mut self, key: String, message: impl FnOnce() -> String) {
        if self.unknown_seen.len() < MAX_UNKNOWN_KINDS && self.unknown_seen.insert(key) {
            tracing::warn!("{}: {}", self.cfg.agent_name, message());
        }
    }

    // ---------------------------------------------------------------------------------
    // Session state

    /// The session is set up: take what the agent reported and say so to the engine.
    pub fn session_ready(&mut self, session_id: &str, setup: &SessionSetup) -> Vec<Action> {
        self.session_id = Some(session_id.to_owned());
        self.options.apply_setup(setup);
        self.expected_mode = self.options.current_mode();
        self.emit_one(AgentEvent::SessionStarted {
            resume: Some(session_id.to_owned()),
            model: self.options.current_model(),
        })
    }

    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    pub fn options(&self) -> &SessionOptions {
        &self.options
    }

    /// The agent answered `session/set_config_option` with the complete option list.
    pub fn replace_config(&mut self, config: Vec<wire::ConfigOption>) -> Vec<Action> {
        let model_before = self.options.current_model();
        self.options.replace_config(config);
        self.expected_mode = self.options.current_mode();
        self.model_changed(model_before)
    }

    /// We asked for mode `id` (with `session/set_mode`) and the agent took it.
    pub fn mode_set(&mut self, id: &str) {
        self.options.set_current_mode(id);
        self.expected_mode = Some(id.to_owned());
    }

    /// We asked for model `id` with the older `session/set_model` and the agent took it.
    pub fn legacy_model_set(&mut self, id: &str) -> Vec<Action> {
        let before = self.options.current_model();
        if let Some(m) = &mut self.options.models {
            m.current_model_id = Some(id.to_owned());
        }
        self.model_changed(before)
    }

    /// We are about to ask for mode `id`: a `current_mode_update` to it is expected.
    pub fn expect_mode(&mut self, id: &str) {
        self.expected_mode = Some(id.to_owned());
    }

    fn model_changed(&mut self, before: Option<String>) -> Vec<Action> {
        let now = self.options.current_model();
        if now != before && now.is_some() {
            if let Some(sid) = self.session_id.clone() {
                return self.emit_one(AgentEvent::SessionStarted {
                    resume: Some(sid),
                    model: now,
                });
            }
        }
        Vec::new()
    }

    /// The slash commands the agent last advertised.
    pub fn commands(&self) -> &[SlashCommand] {
        &self.commands
    }

    pub fn begin_replay(&mut self) {
        self.replaying = true;
    }

    pub fn end_replay(&mut self) {
        self.replaying = false;
        self.text = None;
    }

    // ---------------------------------------------------------------------------------
    // Turns

    /// A turn starts. Returns its generation (for [`Translator::end_turn`]) and the notices
    /// kept for it.
    pub fn begin_turn(&mut self) -> (u64, Vec<Action>) {
        self.generation += 1;
        // A new session costs nothing yet; a picked-up one starts from what it last said.
        self.turn_cost_base = Some(self.session_cost.unwrap_or(0.0));
        self.turn = Some(Turn {
            generation: self.generation,
            ..Turn::default()
        });
        let mut out = Vec::new();
        for text in std::mem::take(&mut self.queued_notices) {
            out.extend(self.notice(&text));
        }
        (self.generation, out)
    }

    pub fn turn_running(&self) -> bool {
        self.turn.is_some()
    }

    pub fn current_generation(&self) -> Option<u64> {
        self.turn.as_ref().map(|t| t.generation)
    }

    pub fn cancel_requested(&self) -> bool {
        self.turn
            .as_ref()
            .map(|t| t.cancel_requested)
            .unwrap_or(false)
    }

    /// What the person said when they denied something, to go before their next message
    /// (ACP cannot carry a reason with a rejection).
    pub fn take_deny_notes(&mut self) -> Option<String> {
        if self.deny_notes.is_empty() {
            return None;
        }
        Some(std::mem::take(&mut self.deny_notes).join("\n"))
    }

    /// A notice item now, or at the start of the next turn when none runs.
    pub fn notice(&mut self, text: &str) -> Vec<Action> {
        if self.turn.is_none() {
            if self.queued_notices.len() < MAX_QUEUED_NOTICES {
                self.queued_notices.push(text.to_owned());
            }
            return Vec::new();
        }
        let mut out = self.close_text(ItemStatus::Completed);
        let id = self.next_id("acp-item");
        let item = AgentItem {
            id,
            parent_id: None,
            status: ItemStatus::InProgress,
            kind: ItemKind::Notice {
                text: text.to_owned(),
            },
        };
        out.extend(self.emit_one(AgentEvent::ItemStarted { item: item.clone() }));
        out.extend(self.emit_one(AgentEvent::ItemCompleted {
            item: AgentItem {
                status: ItemStatus::Completed,
                ..item
            },
        }));
        out
    }

    /// The person stopped the turn: every waiting permission request is answered
    /// `cancelled` (the specification requires it) and the turn is marked so its end is
    /// `Interrupted`. The caller sends `session/cancel`. Returns nothing if no turn runs.
    pub fn interrupt(&mut self) -> Vec<Action> {
        let Some(turn) = self.turn.as_mut() else {
            return Vec::new();
        };
        turn.cancel_requested = true;
        self.cancel_permissions()
    }

    fn cancel_permissions(&mut self) -> Vec<Action> {
        let mut ids: Vec<String> = self.permissions.keys().cloned().collect();
        ids.sort();
        ids.into_iter()
            .filter_map(|id| self.permissions.remove(&id))
            .map(|p| Action::Respond {
                id: p.rpc_id,
                result: Ok(wire::permission_cancelled()),
            })
            .collect()
    }

    /// The turn of `generation` ended. Does nothing if that turn is already over.
    pub fn end_turn(&mut self, generation: u64, end: PromptEnd) -> Vec<Action> {
        if self.current_generation() != Some(generation) {
            return Vec::new();
        }
        let cancelled = self.cancel_requested();
        let name = self.cfg.agent_name.clone();
        let mut notice = None;
        let outcome = match end {
            _ if cancelled => TurnOutcome::Interrupted,
            PromptEnd::Stopped(StopReason::Cancelled) => TurnOutcome::Interrupted,
            PromptEnd::Stopped(StopReason::EndTurn) => TurnOutcome::Completed,
            PromptEnd::Stopped(StopReason::Unknown) => {
                tracing::warn!("{name}: the turn ended with a stop reason this app does not know");
                TurnOutcome::Completed
            }
            PromptEnd::Stopped(StopReason::Refusal) => TurnOutcome::Failed {
                message: format!("{name} declined to continue with this request."),
            },
            PromptEnd::Stopped(StopReason::MaxTokens) => {
                notice = Some(format!(
                    "{name} stopped because the answer reached the model's length limit."
                ));
                TurnOutcome::Completed
            }
            PromptEnd::Stopped(StopReason::MaxTurnRequests) => {
                notice = Some(format!(
                    "{name} stopped after its limit of model requests for one turn. Send another message to let it go on."
                ));
                TurnOutcome::Completed
            }
            PromptEnd::Error(CallError::Rpc(e)) if e.code == codes::REQUEST_CANCELLED => {
                TurnOutcome::Interrupted
            }
            PromptEnd::Error(CallError::Rpc(e)) if e.code == codes::AUTH_REQUIRED => {
                TurnOutcome::Failed {
                    message: self.cfg.not_signed_in.clone(),
                }
            }
            PromptEnd::Error(e) => TurnOutcome::Failed {
                message: e.sentence(&name),
            },
            PromptEnd::Lost(message) => TurnOutcome::Failed { message },
        };
        let mut out = Vec::new();
        if let Some(text) = notice {
            out.extend(self.notice(&text));
        }
        let status = match outcome {
            TurnOutcome::Completed => ItemStatus::Completed,
            TurnOutcome::Interrupted => ItemStatus::Cancelled,
            TurnOutcome::Failed { .. } => ItemStatus::Failed,
        };
        out.extend(self.close_text(status));
        out.extend(self.cancel_permissions());
        if let Some(mut turn) = self.turn.take() {
            for id in std::mem::take(&mut turn.tool_order) {
                if let Some(open) = turn.tools.remove(&id) {
                    let mut item = open.item;
                    item.status = status;
                    out.extend(self.emit_one(AgentEvent::ItemCompleted { item }));
                }
            }
            if let Some(mut todos) = turn.todos.take() {
                todos.status = ItemStatus::Completed;
                out.extend(self.emit_one(AgentEvent::ItemCompleted { item: todos }));
            }
        }
        out.extend(self.emit_one(AgentEvent::TurnCompleted { outcome }));
        out
    }

    /// The program ended. A running turn fails with `message`; then `Closed`. With
    /// `error: None` (we closed it ourselves) a running turn is interrupted instead.
    pub fn closed(&mut self, error: Option<String>) -> Vec<Action> {
        let mut out = Vec::new();
        if let Some(generation) = self.current_generation() {
            let end = match &error {
                Some(m) => PromptEnd::Lost(m.clone()),
                None => {
                    if let Some(t) = self.turn.as_mut() {
                        t.cancel_requested = true;
                    }
                    PromptEnd::Stopped(StopReason::Cancelled)
                }
            };
            out.extend(self.end_turn(generation, end));
        }
        self.permissions.clear();
        out.extend(self.emit_one(AgentEvent::Closed { error }));
        self.closed = true;
        out
    }

    pub fn is_closed(&self) -> bool {
        self.closed
    }

    // ---------------------------------------------------------------------------------
    // Messages from the agent

    /// A notification from the agent.
    pub fn handle_notification(&mut self, method: &str, params: &Value) -> Vec<Action> {
        match method {
            "session/update" => self.session_update(params),
            "auth/status_update" => Vec::new(),
            other => {
                let other = other.to_owned();
                self.log_once(format!("notification {other}"), || {
                    format!("ignored the notification {other:?}, which this app does not use")
                });
                Vec::new()
            }
        }
    }

    /// A request from the agent, to be answered.
    pub fn handle_request(&mut self, id: Value, method: &str, params: &Value) -> Vec<Action> {
        match method {
            "session/request_permission" => self.permission_request(id, params),
            "fs/read_text_file" | "fs/write_text_file" if self.cfg.client_fs => {
                vec![Action::ServeFs {
                    id,
                    method: method.to_owned(),
                    params: params.clone(),
                }]
            }
            other => {
                let other = other.to_owned();
                self.log_once(format!("request {other}"), || {
                    format!("answered the request {other:?} with \"method not found\"")
                });
                vec![Action::Respond {
                    id,
                    result: Err(RpcError::method_not_found(method)),
                }]
            }
        }
    }

    /// The person answered the permission request `request_id`.
    pub fn approve(
        &mut self,
        request_id: &str,
        decision: &ApprovalDecision,
    ) -> Result<Vec<Action>, String> {
        let Some(p) = self.permissions.remove(request_id) else {
            return Err("Nothing is waiting for that approval any more.".into());
        };
        if let ApprovalDecision::Deny { message: Some(m) } = decision {
            if !m.trim().is_empty() && self.deny_notes.len() < MAX_QUEUED_NOTICES {
                self.deny_notes.push(format!(
                    "(About \"{}\", which I declined: {})",
                    p.title,
                    m.trim()
                ));
            }
        }
        let result = match choose_option(&p.options, decision) {
            PermissionAnswer::Selected(option) => wire::permission_selected(&option),
            PermissionAnswer::Cancelled => wire::permission_cancelled(),
        };
        Ok(vec![Action::Respond {
            id: p.rpc_id,
            result: Ok(result),
        }])
    }

    pub fn pending_permissions(&self) -> usize {
        self.permissions.len()
    }

    fn permission_request(&mut self, id: Value, params: &Value) -> Vec<Action> {
        let req: RequestPermissionRequest = parse_or_default(params);
        if self.turn.is_none() || self.cancel_requested() || self.replaying {
            return vec![Action::Respond {
                id,
                result: Ok(wire::permission_cancelled()),
            }];
        }
        let fields = req.tool_call;
        let mut out = Vec::new();
        // Merge what the request says into the call's item, so the item shows it too.
        let known = self
            .turn
            .as_ref()
            .map(|t| t.tools.contains_key(&fields.tool_call_id))
            .unwrap_or(false);
        let call = if known {
            out.extend(self.tool_update(&fields, false));
            self.turn
                .as_ref()
                .and_then(|t| t.tools.get(&fields.tool_call_id))
                .map(|o| o.call.clone())
                .unwrap_or_else(|| ToolCall::new(&fields))
        } else {
            ToolCall::new(&fields)
        };
        let request_id = self.next_id("acp-perm");
        let title = if call.title.trim().is_empty() {
            call.name.clone().unwrap_or_else(|| "a tool call".into())
        } else {
            call.title.clone()
        };
        self.permissions.insert(
            request_id.clone(),
            PendingPermission {
                rpc_id: id,
                options: req.options,
                title,
            },
        );
        out.extend(self.emit_one(AgentEvent::ApprovalRequested {
            request_id,
            parent_id: None,
            request: call.approval_request(&self.cfg.cwd),
        }));
        out
    }

    fn session_update(&mut self, params: &Value) -> Vec<Action> {
        if let (Some(ours), Some(theirs)) = (
            self.session_id.as_deref(),
            params.get("sessionId").and_then(Value::as_str),
        ) {
            if ours != theirs {
                let theirs = theirs.to_owned();
                self.log_once(format!("session {theirs}"), || {
                    format!("ignored updates for another session ({theirs})")
                });
                return Vec::new();
            }
        }
        let Some(update) = params.get("update") else {
            return Vec::new();
        };
        let kind = update
            .get("sessionUpdate")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        match kind.as_str() {
            // State, kept even during a replay and outside a turn.
            "available_commands_update" => {
                let u: AvailableCommandsUpdate = parse_or_default(update);
                self.commands = u
                    .available_commands
                    .into_iter()
                    .filter(|c| !c.name.trim().is_empty())
                    .take(MAX_COMMANDS)
                    .map(|c| SlashCommand {
                        name: c.name.trim_start_matches('/').to_owned(),
                        description: c.description,
                        argument_hint: None,
                        kind: None,
                        source: None,
                    })
                    .collect();
                Vec::new()
            }
            "current_mode_update" => {
                let u: CurrentModeUpdate = parse_or_default(update);
                self.mode_update(u.current_mode_id)
            }
            "config_option_update" => {
                let u: ConfigOptionUpdate = parse_or_default(update);
                let mode_before = self.options.current_mode();
                let model_before = self.options.current_model();
                self.options.replace_config(u.config_options);
                let mut out = self.model_changed(model_before);
                let mode_now = self.options.current_mode();
                if mode_now != mode_before {
                    if let Some(m) = mode_now {
                        out.extend(self.mode_update(m));
                    }
                }
                out
            }
            "session_info_update" | "user_message_chunk" => Vec::new(),
            "usage_update" if self.replaying => {
                let u: UsageUpdate = parse_or_default(update);
                if let Some(c) = u.cost.filter(|c| c.currency.eq_ignore_ascii_case("USD")) {
                    self.session_cost = Some(c.amount);
                }
                Vec::new()
            }
            _ if self.replaying => Vec::new(),
            "usage_update" => {
                let u: UsageUpdate = parse_or_default(update);
                // The agent gives the session's running cost; the app's `cost_usd` is the
                // turn's own, so it is what was added since the turn began.
                let session = u
                    .cost
                    .filter(|c| c.currency.eq_ignore_ascii_case("USD"))
                    .map(|c| c.amount);
                if session.is_some() {
                    self.session_cost = session;
                }
                let cost_usd = match (session, self.turn_cost_base) {
                    (Some(now), Some(base)) if self.turn.is_some() => Some((now - base).max(0.0)),
                    _ => None,
                };
                self.emit_one(AgentEvent::Usage(Usage {
                    context_used: u.used,
                    context_window: u.size,
                    cost_usd,
                    ..Usage::default()
                }))
            }
            // Content: only inside a turn.
            _ if self.turn.is_none() => {
                let k = kind.clone();
                self.log_once(format!("outside {k}"), || {
                    format!("skipped a {k:?} update that came while no turn was running")
                });
                Vec::new()
            }
            "agent_message_chunk" => self.chunk(update, false),
            "agent_thought_chunk" => self.chunk(update, true),
            "tool_call" => {
                let f: ToolCallFields = parse_or_default(update);
                self.tool_update(&f, true)
            }
            "tool_call_update" => {
                let f: ToolCallFields = parse_or_default(update);
                self.tool_update(&f, false)
            }
            "plan" => {
                let p: Plan = parse_or_default(update);
                self.plan(p)
            }
            "notice" => {
                let n: NoticeUpdate = parse_or_default(update);
                let text = match n.description {
                    Some(d) if !d.trim().is_empty() => format!("{}: {}", n.title, d),
                    _ => n.title,
                };
                if text.trim().is_empty() {
                    Vec::new()
                } else {
                    self.notice(&text)
                }
            }
            _ => {
                let k = kind.clone();
                self.log_once(format!("update {k}"), || {
                    format!("skipped the session update kind {k:?}, which this app does not know")
                });
                Vec::new()
            }
        }
    }

    fn mode_update(&mut self, id: String) -> Vec<Action> {
        self.options.set_current_mode(&id);
        if self.expected_mode.as_deref() == Some(id.as_str()) || id.is_empty() {
            return Vec::new();
        }
        self.expected_mode = Some(id.clone());
        if self.replaying {
            return Vec::new();
        }
        let name = self.options.mode_name(&id);
        let text = format!(
            "{} switched itself to the mode \"{name}\".",
            self.cfg.agent_name
        );
        self.notice(&text)
    }

    fn chunk(&mut self, update: &Value, thought: bool) -> Vec<Action> {
        let c: ContentChunk = parse_or_default(update);
        let piece = c.content.display_text();
        let mut out = Vec::new();
        let same = match &self.text {
            Some(t) => {
                t.thought == thought
                    && match (&t.message_id, &c.message_id) {
                        (Some(a), Some(b)) => a == b,
                        _ => true,
                    }
            }
            None => false,
        };
        if !same {
            out.extend(self.close_text(ItemStatus::Completed));
            let id = self.next_id("acp-item");
            let kind = if thought {
                ItemKind::Reasoning {
                    text: String::new(),
                }
            } else {
                ItemKind::AssistantMessage {
                    text: String::new(),
                }
            };
            out.extend(self.emit_one(AgentEvent::ItemStarted {
                item: AgentItem {
                    id: id.clone(),
                    parent_id: None,
                    status: ItemStatus::InProgress,
                    kind,
                },
            }));
            self.text = Some(OpenText {
                item_id: id,
                thought,
                message_id: c.message_id.clone(),
                text: String::new(),
                cut: false,
            });
        }
        if piece.is_empty() {
            return out;
        }
        let Some(t) = self.text.as_mut() else {
            return out;
        };
        if t.message_id.is_none() {
            t.message_id = c.message_id;
        }
        if t.text.len() + piece.len() > MAX_TEXT_BYTES {
            if !t.cut {
                t.cut = true;
                tracing::warn!(
                    "{}: a message was longer than the app keeps; the rest is dropped",
                    self.cfg.agent_name
                );
            }
            return out;
        }
        t.text.push_str(&piece);
        let item_id = t.item_id.clone();
        out.extend(self.emit_one(AgentEvent::ItemDelta {
            item_id,
            field: DeltaField::Text,
            text: piece,
        }));
        out
    }

    fn close_text(&mut self, status: ItemStatus) -> Vec<Action> {
        let Some(t) = self.text.take() else {
            return Vec::new();
        };
        let kind = if t.thought {
            ItemKind::Reasoning { text: t.text }
        } else {
            ItemKind::AssistantMessage { text: t.text }
        };
        self.emit_one(AgentEvent::ItemCompleted {
            item: AgentItem {
                id: t.item_id,
                parent_id: None,
                status,
                kind,
            },
        })
    }

    /// A `tool_call` (`create`) or `tool_call_update`. An update for a call never seen is
    /// taken as its creation.
    fn tool_update(&mut self, f: &ToolCallFields, create: bool) -> Vec<Action> {
        if f.tool_call_id.is_empty() {
            return Vec::new();
        }
        let mut out = self.close_text(ItemStatus::Completed);
        let cwd = self.cfg.cwd.clone();
        let known = self
            .turn
            .as_ref()
            .map(|t| t.tools.contains_key(&f.tool_call_id))
            .unwrap_or(false);
        if !known {
            let count = self.turn.as_ref().map(|t| t.tools.len()).unwrap_or(0);
            if count >= MAX_TOOLS_PER_TURN {
                self.log_once("too many tools".into(), || {
                    "more tool calls in one turn than the app tracks; the rest are skipped".into()
                });
                return out;
            }
            if !create {
                tracing::debug!(
                    "a tool call update came before its tool call; taking it as the call"
                );
            }
            let call = ToolCall::new(f);
            let category = Category::of(call.kind);
            let id = self.next_id("acp-item");
            let item = AgentItem {
                id,
                parent_id: None,
                status: ItemStatus::InProgress,
                kind: call.item_kind(category, &cwd),
            };
            out.extend(self.emit_one(AgentEvent::ItemStarted { item: item.clone() }));
            let finished = call.is_finished();
            let status = call.status;
            if finished {
                out.extend(self.emit_one(AgentEvent::ItemCompleted {
                    item: AgentItem {
                        status: item_status(status),
                        ..item
                    },
                }));
            } else if let Some(turn) = self.turn.as_mut() {
                turn.tool_order.push(f.tool_call_id.clone());
                turn.tools.insert(
                    f.tool_call_id.clone(),
                    OpenTool {
                        call,
                        item,
                        category,
                    },
                );
            }
            return out;
        }
        let Some(turn) = self.turn.as_mut() else {
            return out;
        };
        let Some(open) = turn.tools.get_mut(&f.tool_call_id) else {
            return out;
        };
        open.call.merge(f);
        let new_kind = open.call.item_kind(open.category, &cwd);
        let events = change_events(&mut open.item, new_kind);
        let finished = open.call.is_finished();
        let status = open.call.status;
        if finished {
            let id = f.tool_call_id.clone();
            turn.tool_order.retain(|t| *t != id);
            if let Some(open) = turn.tools.remove(&id) {
                for e in events {
                    // Deltas and updates just before completion are folded into it.
                    if let AgentEvent::ItemDelta { .. } | AgentEvent::ItemUpdated { .. } = e {
                        continue;
                    }
                    out.extend(self.emit_one(e));
                }
                out.extend(self.emit_one(AgentEvent::ItemCompleted {
                    item: AgentItem {
                        status: item_status(status),
                        ..open.item
                    },
                }));
            }
        } else {
            for e in events {
                out.extend(self.emit_one(e));
            }
        }
        out
    }

    fn plan(&mut self, p: Plan) -> Vec<Action> {
        let mut out = self.close_text(ItemStatus::Completed);
        let entries: Vec<TodoEntry> = p
            .entries
            .into_iter()
            .filter(|e| !e.content.trim().is_empty())
            .map(|e| TodoEntry {
                text: e.content,
                status: match e.status.as_str() {
                    "in_progress" => TodoStatus::InProgress,
                    "completed" => TodoStatus::Done,
                    _ => TodoStatus::Pending,
                },
            })
            .collect();
        let existing = self.turn.as_ref().and_then(|t| t.todos.clone());
        let event = match existing {
            Some(mut item) => {
                item.kind = ItemKind::Todos { entries };
                if let Some(t) = self.turn.as_mut() {
                    t.todos = Some(item.clone());
                }
                AgentEvent::ItemUpdated { item }
            }
            None => {
                let item = AgentItem {
                    id: self.next_id("acp-item"),
                    parent_id: None,
                    status: ItemStatus::InProgress,
                    kind: ItemKind::Todos { entries },
                };
                if let Some(t) = self.turn.as_mut() {
                    t.todos = Some(item.clone());
                }
                AgentEvent::ItemStarted { item }
            }
        };
        out.extend(self.emit_one(event));
        out
    }

    fn emit_one(&self, event: AgentEvent) -> Vec<Action> {
        if self.closed {
            return Vec::new();
        }
        vec![Action::Emit(event)]
    }
}

fn item_status(s: wire::ToolStatus) -> ItemStatus {
    match s {
        wire::ToolStatus::Failed => ItemStatus::Failed,
        wire::ToolStatus::Completed => ItemStatus::Completed,
        _ => ItemStatus::InProgress,
    }
}

/// The events that take `item` (in progress) to `new_kind`, and the item updated: an
/// `ItemDelta` when only streamed text grew at its end, else a whole `ItemUpdated`.
fn change_events(item: &mut AgentItem, new_kind: ItemKind) -> Vec<AgentEvent> {
    if item.kind == new_kind {
        return Vec::new();
    }
    let delta = match (&item.kind, &new_kind) {
        (
            ItemKind::Command {
                command: c1,
                cwd: d1,
                output: o1,
                exit_code: e1,
                ..
            },
            ItemKind::Command {
                command: c2,
                cwd: d2,
                output: o2,
                exit_code: e2,
                ..
            },
        ) if c1 == c2 && d1 == d2 && e1 == e2 && o2.starts_with(o1.as_str()) => {
            Some((DeltaField::Output, o2[o1.len()..].to_owned()))
        }
        (
            ItemKind::Tool {
                name: n1,
                title: t1,
                input: i1,
                output: o1,
                ..
            },
            ItemKind::Tool {
                name: n2,
                title: t2,
                input: i2,
                output: Some(o2),
                ..
            },
        ) if n1 == n2 && t1 == t2 && i1 == i2 => {
            let before = o1.as_deref().unwrap_or("");
            o2.starts_with(before)
                .then(|| (DeltaField::Output, o2[before.len()..].to_owned()))
        }
        (ItemKind::Reasoning { text: a }, ItemKind::Reasoning { text: b })
            if b.starts_with(a.as_str()) =>
        {
            Some((DeltaField::Text, b[a.len()..].to_owned()))
        }
        _ => None,
    };
    item.kind = new_kind;
    match delta {
        Some((field, text)) if !text.is_empty() => vec![AgentEvent::ItemDelta {
            item_id: item.id.clone(),
            field,
            text,
        }],
        _ => vec![AgentEvent::ItemUpdated { item: item.clone() }],
    }
}

/// What a failed `session/new` (or `session/load`) means to the engine: "authentication
/// required" is not being signed in, with `not_signed_in` as the sentence; anything else is
/// a failure in words.
pub fn setup_error(
    agent_name: &str,
    not_signed_in: &str,
    e: &CallError,
) -> pp_provider::ProviderError {
    if e.code() == Some(codes::AUTH_REQUIRED) {
        pp_provider::ProviderError::NotSignedIn(not_signed_in.to_owned())
    } else {
        pp_provider::ProviderError::Failed(e.sentence(agent_name))
    }
}

/// The events of a list of actions, for tests and callers that only want those.
pub fn events_of(actions: &[Action]) -> Vec<AgentEvent> {
    actions
        .iter()
        .filter_map(|a| match a {
            Action::Emit(e) => Some(e.clone()),
            _ => None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tr() -> Translator {
        let mut t = Translator::new(Config {
            agent_name: "Agent".into(),
            cwd: PathBuf::from(if cfg!(windows) { r"C:\w" } else { "/w" }),
            client_fs: false,
            not_signed_in: "Agent isn't signed in.".into(),
        });
        t.session_ready("s1", &SessionSetup::default());
        t
    }

    fn update(u: Value) -> Value {
        json!({"sessionId": "s1", "update": u})
    }

    #[test]
    fn content_outside_a_turn_is_skipped_but_state_is_kept() {
        let mut t = tr();
        let out = t.handle_notification(
            "session/update",
            &update(json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "hi"}})),
        );
        assert!(out.is_empty());
        t.handle_notification(
            "session/update",
            &update(json!({"sessionUpdate": "available_commands_update", "availableCommands": [{"name": "/web", "description": "Search"}]})),
        );
        assert_eq!(t.commands()[0].name, "web");
    }

    #[test]
    fn a_changed_message_id_starts_a_new_message() {
        let mut t = tr();
        let (g, _) = t.begin_turn();
        let mut all = Vec::new();
        for (mid, text) in [("m1", "a"), ("m1", "b"), ("m2", "c")] {
            all.extend(t.handle_notification(
                "session/update",
                &update(json!({"sessionUpdate": "agent_message_chunk", "messageId": mid, "content": {"type": "text", "text": text}})),
            ));
        }
        all.extend(t.end_turn(g, PromptEnd::Stopped(StopReason::EndTurn)));
        let ev = events_of(&all);
        pp_provider::testing::check_stream_turns(&ev, 1).unwrap();
        let items = pp_provider::testing::items_of(&ev);
        assert_eq!(items.len(), 2);
        assert_eq!(
            items[0].kind,
            ItemKind::AssistantMessage { text: "ab".into() }
        );
    }

    #[test]
    fn the_cost_is_each_turns_own_not_the_sessions_running_total() {
        let mut t = tr();
        let cost_of = |out: &[Action]| {
            events_of(out).iter().find_map(|e| match e {
                AgentEvent::Usage(u) => Some(u.cost_usd),
                _ => None,
            })
        };
        let usage = |amount: f64| {
            update(
                json!({"sessionUpdate": "usage_update", "used": 10, "size": 100,
                          "cost": {"amount": amount, "currency": "USD"}}),
            )
        };
        let (g, _) = t.begin_turn();
        let out = t.handle_notification("session/update", &usage(0.25));
        assert_eq!(cost_of(&out), Some(Some(0.25)));
        t.end_turn(g, PromptEnd::Stopped(StopReason::EndTurn));
        let (g, _) = t.begin_turn();
        let out = t.handle_notification("session/update", &usage(0.40));
        let cost = cost_of(&out).flatten().unwrap();
        assert!((cost - 0.15).abs() < 1e-9, "{cost}");
        t.end_turn(g, PromptEnd::Stopped(StopReason::EndTurn));
    }

    #[test]
    fn ending_a_turn_twice_sends_one_completion() {
        let mut t = tr();
        let (g, _) = t.begin_turn();
        let a = t.end_turn(g, PromptEnd::Stopped(StopReason::EndTurn));
        let b = t.end_turn(g, PromptEnd::Stopped(StopReason::EndTurn));
        assert_eq!(events_of(&a).len(), 1);
        assert!(b.is_empty());
    }

    #[test]
    fn nothing_after_closed() {
        let mut t = tr();
        let (_g, _) = t.begin_turn();
        let out = t.closed(Some("It crashed.".into()));
        let ev = events_of(&out);
        assert_eq!(
            ev,
            vec![
                AgentEvent::TurnCompleted {
                    outcome: TurnOutcome::Failed {
                        message: "It crashed.".into()
                    }
                },
                AgentEvent::Closed {
                    error: Some("It crashed.".into())
                }
            ]
        );
        assert!(t.notice("late").is_empty());
    }
}
