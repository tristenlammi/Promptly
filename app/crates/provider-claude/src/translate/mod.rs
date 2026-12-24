//! Claude Code's stream-json output as the app's timeline: a pure state machine, lines in,
//! [`AgentEvent`]s out. No process, no I/O, no clock (the caller passes the time), so it is
//! tested against recorded transcripts in `tests/fixtures/`.
//!
//! What the session tells it besides the lines: a turn begins ([`Translator::begin_turn`]),
//! the person asked to stop ([`Translator::interrupt_requested`]), how a request was answered
//! ([`Translator::take_pending`] and [`Translator::note_denied`]), and that the program ended
//! ([`Translator::process_ended`]).
//!
//! # What Claude Code 2.1.332 was seen to print (and so what this expects)
//!
//! * `system/init` after each user message (not at start), with `session_id` and `model`.
//! * With `--include-partial-messages`: `stream_event`s (`message_start`,
//!   `content_block_start`, `content_block_delta` with `text_delta` / `thinking_delta`,
//!   `content_block_stop`, `message_delta`, `message_stop`) for the main conversation only,
//!   then one `assistant` line per finished content block, sharing the message id.
//! * Thinking blocks are empty (only a signature) unless started with
//!   `--thinking-display summarized`.
//! * Tool results come back as `user` lines with `tool_result` blocks and a structured
//!   `tool_use_result` (Bash: `stdout`/`stderr`/`interrupted`; Edit: `structuredPatch`,
//!   `originalFile`; Write: `type: "create"` or an update with a patch).
//! * A sub-agent's lines carry `parent_tool_use_id` = the `Agent` tool call's id, arrive
//!   whole (no partials), and its first `user` line is its prompt.
//! * One `result` per turn; an interrupted turn ends with `subtype: error_during_execution`.

mod requests;
mod tools;
mod usage;

use std::collections::{HashMap, HashSet};

use pp_protocol::timeline::{GoalState, ItemKind, ItemStatus};
use serde_json::Value;

use crate::text::{capped, Growing, ITEM_TEXT_LIMIT};
use pp_provider::{AgentEvent, AgentItem, TurnOutcome};

pub use requests::{
    answer_reply, decision_reply, error_reply, questions_of, refusal, reply, session_rules,
    Pending, DEFAULT_DENIAL, DEFAULT_PLAN_DENIAL,
};
pub use tools::{planned_changes, result_text, write_changes};
pub use usage::{limits_of_usage, rate_limits_of, usage_of};

/// What one line produced: events for the sink, and lines to write back to the program (the
/// answer to a control request that cannot wait for the person).
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Step {
    pub events: Vec<AgentEvent>,
    pub replies: Vec<Value>,
}

impl Step {
    fn events(events: Vec<AgentEvent>) -> Step {
        Step {
            events,
            replies: Vec::new(),
        }
    }
}

/// The most distinct unknown message kinds that are each logged once.
const WARN_LIMIT: usize = 200;
/// The most sub-agent summaries kept while their calls are open.
const SUMMARY_KEEP: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BlockKind {
    Text,
    Thinking,
    Other,
}

/// One content block of the message being streamed.
struct StreamBlock {
    index: u64,
    kind: BlockKind,
    item: Option<String>,
    done: bool,
}

/// An item that was started and not yet completed.
struct Open {
    item: AgentItem,
    text: Growing,
    started_ms: u64,
    /// The tool's name and input, for tool calls.
    tool: Option<(String, Value)>,
}

/// See the module docs.
pub struct Translator {
    cwd: String,
    turn: u32,
    turn_active: bool,
    /// The running turn is one Claude Code began by itself.
    own_turn: bool,
    /// The last turn was ended here, before Claude Code said so: what still comes of it, up
    /// to its `result`, is nobody's.
    cut_short: bool,
    interrupting: bool,
    seq: u64,
    session_id: Option<String>,
    model: Option<String>,
    permission_mode: Option<String>,
    /// The goal Claude Code is holding the conversation to (`/goal`), how many checks have
    /// found it not met, and whether Claude Code gave up checking in this turn.
    goal: Option<String>,
    goal_rounds: u32,
    goal_paused: bool,
    /// The id Claude Code gave the last message the model wrote in this turn: the place a
    /// later session can be picked up from (`--resume-session-at`).
    last_written: Option<String>,
    stream_msg: Option<String>,
    stream_blocks: Vec<StreamBlock>,
    order: Vec<String>,
    open: HashMap<String, Open>,
    /// Tool call id -> item id, for this turn. `None`: the call has no item of its own.
    tool_items: HashMap<String, Option<String>>,
    /// Kinds of the items of this turn that completed, for parents named later.
    sub_agents: HashSet<String>,
    pending: HashMap<String, Pending>,
    denied: HashSet<String>,
    todos: Option<String>,
    sub_summaries: HashMap<String, String>,
    /// The model each running sub-agent's lines name, by the tool call that started it.
    sub_models: HashMap<String, String>,
    last_cost_total: Option<f64>,
    context_used: Option<u64>,
    warned: HashSet<String>,
    notice: Option<String>,
    /// The files the person attached to their messages, by path (see `same_file_key`).
    /// Claude Code asks before reading outside the project; these it may read unasked.
    attached: HashSet<String>,
}

impl Translator {
    /// `cwd` is the session's working directory, for showing paths relative to it.
    pub fn new(cwd: &str) -> Self {
        Translator {
            cwd: cwd.to_owned(),
            turn: 0,
            turn_active: false,
            own_turn: false,
            cut_short: false,
            interrupting: false,
            seq: 0,
            session_id: None,
            model: None,
            permission_mode: None,
            goal: None,
            goal_rounds: 0,
            goal_paused: false,
            last_written: None,
            stream_msg: None,
            stream_blocks: Vec::new(),
            order: Vec::new(),
            open: HashMap::new(),
            tool_items: HashMap::new(),
            sub_agents: HashSet::new(),
            pending: HashMap::new(),
            denied: HashSet::new(),
            todos: None,
            sub_summaries: HashMap::new(),
            sub_models: HashMap::new(),
            last_cost_total: None,
            context_used: None,
            warned: HashSet::new(),
            attached: HashSet::new(),
            notice: None,
        }
    }

    pub fn cwd(&self) -> &str {
        &self.cwd
    }

    /// The conversation id Claude Code gave, once it has.
    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    /// The model Claude Code said it uses, once it has.
    pub fn model(&self) -> Option<&str> {
        self.model.as_deref()
    }

    /// The permission mode Claude Code last reported (`system/status`), if it has.
    pub fn permission_mode(&self) -> Option<&str> {
        self.permission_mode.as_deref()
    }

    /// Record a permission mode the session set and Claude Code confirmed.
    pub fn set_permission_mode(&mut self, mode: &str) {
        self.permission_mode = Some(mode.to_owned());
    }

    pub fn is_turn_active(&self) -> bool {
        self.turn_active
    }

    /// How many turns have begun.
    pub fn turn_number(&self) -> u32 {
        self.turn
    }

    /// Show `text` as a notice at the start of the next turn.
    pub fn notice_next_turn(&mut self, text: String) {
        self.notice = Some(text);
    }

    /// The person's message has been handed to the program.
    pub fn begin_turn(&mut self) -> Vec<AgentEvent> {
        self.turn += 1;
        self.turn_active = true;
        self.own_turn = false;
        self.cut_short = false;
        self.interrupting = false;
        self.stream_msg = None;
        self.stream_blocks.clear();
        let mut out = Vec::new();
        if let Some(text) = self.notice.take() {
            self.notice_item(text, &mut out);
        }
        out
    }

    /// Whether the running turn is one Claude Code began by itself.
    pub fn is_own_turn(&self) -> bool {
        self.turn_active && self.own_turn
    }

    /// Claude Code speaks with no message to answer: something it had left running has
    /// ended, or a time it had set itself has come.
    fn goes_on_by_itself(&self, kind: &str, v: &Value) -> bool {
        let speaks = kind == "assistant"
            || (kind == "stream_event"
                && v.pointer("/event/type").and_then(Value::as_str) == Some("message_start"));
        speaks && !self.turn_active && !self.cut_short && self.turn > 0 && is_main(v)
    }

    /// The person asked to stop the running turn: what is still open ends `Cancelled` and the
    /// turn `Interrupted`, when Claude Code's `result` comes (or [`Translator::end_turn`]).
    pub fn interrupt_requested(&mut self) {
        if self.turn_active {
            self.interrupting = true;
        }
    }

    pub fn is_interrupting(&self) -> bool {
        self.interrupting
    }

    /// The request `request_id` waits for the person; it is removed (answered once).
    pub fn take_pending(&mut self, request_id: &str) -> Option<Pending> {
        self.pending.remove(request_id)
    }

    /// The request `request_id`, still waiting.
    pub fn pending(&self, request_id: &str) -> Option<&Pending> {
        self.pending.get(request_id)
    }

    /// The person said no to the tool call `tool_use_id`: its item ends `Cancelled`.
    pub fn note_denied(&mut self, tool_use_id: &str) {
        if self.turn_active && self.denied.len() < 1000 {
            self.denied.insert(tool_use_id.to_owned());
        }
    }

    /// The person attached the file at `path` to a message: reading that one file is theirs
    /// to have asked for, so it is not asked about again.
    pub fn note_attached(&mut self, path: &str) {
        if self.attached.len() < 10_000 {
            self.attached.insert(same_file_key(path));
        }
    }

    /// The person said yes to the tool call `tool_use_id` at `now_ms`: its item's time runs
    /// from now, so a command's duration is how long it ran, not how long it waited for a yes.
    pub fn note_approved(&mut self, tool_use_id: &str, now_ms: u64) {
        if let Some(Some(id)) = self.tool_items.get(tool_use_id).cloned() {
            if let Some(open) = self.open.get_mut(&id) {
                open.started_ms = now_ms;
            }
        }
    }

    /// Translate one line of the program's output. `now_ms` is the time it was read, for
    /// command durations.
    pub fn on_line(&mut self, v: &Value, now_ms: u64) -> Step {
        let Some(kind) = v.get("type").and_then(Value::as_str) else {
            self.warn_once("a line without a type");
            return Step::default();
        };
        if self.goes_on_by_itself(kind, v) {
            let mut events = vec![AgentEvent::TurnStarted];
            events.extend(self.begin_turn());
            self.own_turn = true;
            let mut step = self.on_line(v, now_ms);
            events.append(&mut step.events);
            step.events = events;
            return step;
        }
        match kind {
            "system" => Step::events(self.system(v)),
            "stream_event" => {
                if self.turn_active && is_main(v) {
                    Step::events(self.stream(v))
                } else {
                    Step::default()
                }
            }
            "assistant" => {
                if self.turn_active {
                    Step::events(self.assistant(v, now_ms))
                } else {
                    Step::default()
                }
            }
            "user" => {
                if self.turn_active {
                    Step::events(self.user(v, now_ms))
                } else {
                    Step::default()
                }
            }
            "result" => Step::events(self.result(v)),
            "rate_limit_event" => Step::events(
                usage::rate_limits_of(v)
                    .map(AgentEvent::RateLimits)
                    .into_iter()
                    .collect(),
            ),
            "control_request" => self.control_request(v),
            "control_cancel_request" => {
                let mut step = Step::default();
                if let Some(id) = v.get("request_id").and_then(Value::as_str) {
                    if self.pending.remove(id).is_some() {
                        step.events.push(AgentEvent::RequestWithdrawn {
                            request_id: id.to_owned(),
                        });
                    }
                }
                step
            }
            "control_response" | "keep_alive" | "tool_progress" => Step::default(),
            other => {
                self.warn_once(&format!("message type {other:?}"));
                Step::default()
            }
        }
    }

    /// End the running turn now with `outcome` (the program died, the session is closing,
    /// or an interrupt was not answered in time). Nothing when no turn is running; a
    /// `result` that comes later is then ignored.
    pub fn end_turn(&mut self, outcome: TurnOutcome) -> Vec<AgentEvent> {
        self.cut_short |= self.turn_active;
        self.close_turn(outcome)
    }

    fn close_turn(&mut self, outcome: TurnOutcome) -> Vec<AgentEvent> {
        if !self.turn_active {
            return Vec::new();
        }
        let mut out = Vec::new();
        let ids: Vec<String> = self.order.clone();
        for id in ids {
            let status = match self.open.get(&id).map(|o| &o.item.kind) {
                None => continue,
                Some(ItemKind::Todos { .. }) => ItemStatus::Completed,
                Some(ItemKind::AssistantMessage { .. } | ItemKind::Reasoning { .. }) => {
                    match outcome {
                        TurnOutcome::Interrupted => ItemStatus::Cancelled,
                        _ => ItemStatus::Completed,
                    }
                }
                Some(_) => match outcome {
                    TurnOutcome::Failed { .. } => ItemStatus::Failed,
                    _ => ItemStatus::Cancelled,
                },
            };
            if let Some(e) = self.complete(&id, status, None) {
                out.push(e);
            }
        }
        self.order.clear();
        self.open.clear();
        self.tool_items.clear();
        self.sub_agents.clear();
        self.pending.clear();
        self.denied.clear();
        self.sub_summaries.clear();
        self.sub_models.clear();
        self.todos = None;
        self.stream_msg = None;
        self.stream_blocks.clear();
        self.turn_active = false;
        self.interrupting = false;
        out.push(AgentEvent::TurnCompleted { outcome });
        out
    }

    /// The program has ended. `error` says why when it was not asked to; a running turn
    /// fails with it. The last event is `Closed`.
    pub fn process_ended(&mut self, error: Option<String>) -> Vec<AgentEvent> {
        let mut out = self.end_turn(match &error {
            Some(message) => TurnOutcome::Failed {
                message: message.clone(),
            },
            None => TurnOutcome::Interrupted,
        });
        out.push(AgentEvent::Closed { error });
        out
    }

    // ----- lines -------------------------------------------------------------------------

    fn system(&mut self, v: &Value) -> Vec<AgentEvent> {
        let mut out = Vec::new();
        let subtype = v.get("subtype").and_then(Value::as_str).unwrap_or("");
        match subtype {
            "init" => {
                let model = str_of(v, "model");
                if model.is_some() {
                    self.model = model.clone();
                }
                if let Some(mode) = str_of(v, "permissionMode") {
                    self.permission_mode = Some(mode);
                }
                if let Some(id) = str_of(v, "session_id") {
                    if self.session_id.as_deref() != Some(id.as_str()) {
                        self.session_id = Some(id.clone());
                        out.push(AgentEvent::SessionStarted {
                            resume: Some(id),
                            model: self.model.clone(),
                        });
                    }
                }
            }
            "status" => {
                if let Some(mode) = str_of(v, "permissionMode") {
                    self.permission_mode = Some(mode);
                }
            }
            "compact_boundary" => self.notice_item(
                "Claude Code compacted the conversation to make room in its context.".into(),
                &mut out,
            ),
            "api_retry" => {
                let attempt = v.get("attempt").and_then(Value::as_u64);
                let max = v.get("max_retries").and_then(Value::as_u64);
                let why = str_of(v, "error").unwrap_or_else(|| "an error".into());
                let text = match (attempt, max) {
                    (Some(a), Some(m)) => format!(
                        "Claude Code ran into {} and is trying again (attempt {a} of {m}).",
                        why.replace('_', " ")
                    ),
                    _ => format!(
                        "Claude Code ran into {} and is trying again.",
                        why.replace('_', " ")
                    ),
                };
                self.notice_item(text, &mut out);
            }
            "model_refusal_fallback" => self.notice_item(
                "Claude Code switched to another model for this answer.".into(),
                &mut out,
            ),
            "notification" if str_of(v, "key").as_deref() == Some("stop-hook-block-cap") => {
                if let Some(condition) = self.goal.clone() {
                    self.goal_paused = true;
                    let round = self.goal_rounds;
                    self.goal_item(
                        condition,
                        GoalState::Paused,
                        Some(round),
                        Some(format!(
                            "Claude Code stopped after {round} checks in a row found the goal \
                             not met. The goal is still set: send a message to take it up \
                             again, or clear it."
                        )),
                        &mut out,
                    );
                } else if let Some(text) = str_of(v, "text") {
                    self.notice_item(crate::text::short(&text, 2000), &mut out);
                }
            }
            "notification" | "informational" => {
                if let Some(text) = str_of(v, "message").or_else(|| str_of(v, "text")) {
                    self.notice_item(crate::text::short(&text, 2000), &mut out);
                }
            }
            "task_notification" => {
                if let (Some(id), Some(summary)) = (str_of(v, "tool_use_id"), str_of(v, "summary"))
                {
                    if self.sub_summaries.len() < SUMMARY_KEEP {
                        self.sub_summaries
                            .insert(id, crate::text::short(&summary, tools::SUMMARY_LIMIT));
                    }
                }
            }
            "task_started"
            | "task_progress"
            | "task_updated"
            | "thinking_tokens"
            | "commands_changed"
            | "hook_started"
            | "hook_progress"
            | "hook_response"
            | "files_persisted"
            | "session_state_changed"
            | "background_tasks_changed"
            | "plugin_install"
            | "memory_recall"
            | "tool_progress"
            | "prompt_suggestion"
            | "auth_status"
            | "permission_denied" => {}
            other => self.warn_once(&format!("system message {other:?}")),
        }
        out
    }

    fn stream(&mut self, v: &Value) -> Vec<AgentEvent> {
        let mut out = Vec::new();
        let Some(e) = v.get("event") else {
            return out;
        };
        match e.get("type").and_then(Value::as_str).unwrap_or("") {
            "message_start" => {
                self.stream_msg = e
                    .get("message")
                    .and_then(|m| m.get("id"))
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                self.stream_blocks.clear();
                if let Some(c) = e
                    .get("message")
                    .and_then(|m| m.get("usage"))
                    .and_then(usage::context_of)
                {
                    self.context_used = Some(c);
                }
            }
            "content_block_start" => {
                let index = e.get("index").and_then(Value::as_u64).unwrap_or(0);
                let kind = match e
                    .get("content_block")
                    .and_then(|b| b.get("type"))
                    .and_then(Value::as_str)
                {
                    Some("text") => BlockKind::Text,
                    Some("thinking") => BlockKind::Thinking,
                    _ => BlockKind::Other,
                };
                let mut item = None;
                if kind == BlockKind::Text {
                    let id = self.stream_item_id(index);
                    out.push(self.start(
                        id.clone(),
                        None,
                        ItemKind::AssistantMessage {
                            text: String::new(),
                        },
                        0,
                        None,
                    ));
                    item = Some(id);
                }
                if self.stream_blocks.len() < 1000 {
                    self.stream_blocks.push(StreamBlock {
                        index,
                        kind,
                        item,
                        done: false,
                    });
                }
            }
            "content_block_delta" => {
                let index = e.get("index").and_then(Value::as_u64).unwrap_or(0);
                let delta = e.get("delta").cloned().unwrap_or(Value::Null);
                let (text, want) = match delta.get("type").and_then(Value::as_str) {
                    Some("text_delta") => (str_of(&delta, "text"), BlockKind::Text),
                    Some("thinking_delta") => (str_of(&delta, "thinking"), BlockKind::Thinking),
                    _ => (None, BlockKind::Other),
                };
                let Some(text) = text.filter(|t| !t.is_empty()) else {
                    return out;
                };
                let Some(pos) = self
                    .stream_blocks
                    .iter()
                    .position(|b| b.index == index && b.kind == want && !b.done)
                else {
                    return out;
                };
                if self.stream_blocks[pos].item.is_none() {
                    let id = self.stream_item_id(index);
                    out.push(self.start(
                        id.clone(),
                        None,
                        ItemKind::Reasoning {
                            text: String::new(),
                        },
                        0,
                        None,
                    ));
                    self.stream_blocks[pos].item = Some(id);
                }
                let Some(id) = self.stream_blocks[pos].item.clone() else {
                    return out;
                };
                if let Some(open) = self.open.get_mut(&id) {
                    if let Some(sent) = open.text.push(&text) {
                        out.push(AgentEvent::ItemDelta {
                            item_id: id,
                            field: pp_protocol::timeline::DeltaField::Text,
                            text: sent,
                        });
                    }
                }
            }
            "message_delta" => {
                if let Some(c) = e.get("usage").and_then(usage::context_of) {
                    self.context_used = Some(c);
                }
            }
            _ => {}
        }
        out
    }

    fn stream_item_id(&mut self, index: u64) -> String {
        let msg = self.stream_msg.clone().unwrap_or_else(|| "msg".into());
        self.seq += 1;
        format!("t{}-{msg}-{index}-{}", self.turn, self.seq)
    }

    fn fresh_id(&mut self, what: &str) -> String {
        self.seq += 1;
        format!("t{}-{what}-{}", self.turn, self.seq)
    }

    fn assistant(&mut self, v: &Value, now_ms: u64) -> Vec<AgentEvent> {
        let mut out = Vec::new();
        let ptu = str_of(v, "parent_tool_use_id");
        let parent = ptu.as_deref().and_then(|p| self.sub_agent_item(p));
        let Some(message) = v.get("message") else {
            return out;
        };
        if let (Some(p), Some(model)) = (ptu.as_deref(), str_of(message, "model")) {
            if self.sub_agents.contains(p) && model != "<synthetic>" {
                self.sub_models
                    .insert(p.to_owned(), crate::text::short(&model, 100));
            }
        }
        // What Claude Code itself says after `/goal`: no model wrote it.
        if str_of(message, "model").as_deref() == Some("<synthetic>") {
            let said = message
                .get("content")
                .and_then(Value::as_array)
                .and_then(|c| c.iter().find_map(|b| str_of(b, "text")))
                .unwrap_or_default();
            if let Some(condition) = said.strip_prefix("Goal set: ") {
                let condition = crate::text::short(condition.trim(), GOAL_LIMIT);
                self.goal = Some(condition.clone());
                self.goal_rounds = 0;
                self.goal_paused = false;
                self.goal_item(condition, GoalState::Set, None, None, &mut out);
                return out;
            }
            if let Some(condition) = said.strip_prefix("Goal cleared: ") {
                self.goal = None;
                self.goal_rounds = 0;
                let condition = crate::text::short(condition.trim(), GOAL_LIMIT);
                self.goal_item(condition, GoalState::Cleared, None, None, &mut out);
                return out;
            }
        }
        if ptu.is_none() {
            if let Some(uuid) = str_of(v, "uuid") {
                self.last_written = Some(uuid);
            }
        }
        let msg_id = str_of(message, "id");
        let streamed = ptu.is_none() && msg_id.is_some() && msg_id == self.stream_msg;
        let blocks = message
            .get("content")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for block in &blocks {
            match block.get("type").and_then(Value::as_str).unwrap_or("") {
                t @ ("text" | "thinking") => {
                    let is_text = t == "text";
                    let full = str_of(block, if is_text { "text" } else { "thinking" })
                        .unwrap_or_default();
                    let want = if is_text {
                        BlockKind::Text
                    } else {
                        BlockKind::Thinking
                    };
                    let existing = if streamed {
                        self.stream_blocks
                            .iter_mut()
                            .find(|b| b.kind == want && !b.done)
                            .map(|b| {
                                b.done = true;
                                b.item.clone()
                            })
                    } else {
                        None
                    };
                    let kind = |text: String| {
                        if is_text {
                            ItemKind::AssistantMessage { text }
                        } else {
                            ItemKind::Reasoning { text }
                        }
                    };
                    match existing.flatten() {
                        Some(id) => {
                            let final_text = if full.is_empty() {
                                self.open
                                    .get(&id)
                                    .map(|o| o.text.as_str().to_owned())
                                    .unwrap_or_default()
                            } else {
                                capped(&full, ITEM_TEXT_LIMIT)
                            };
                            if let Some(e) =
                                self.complete(&id, ItemStatus::Completed, Some(kind(final_text)))
                            {
                                out.push(e);
                            }
                        }
                        None => {
                            if full.trim().is_empty() {
                                continue;
                            }
                            let id = self.fresh_id(if is_text { "text" } else { "thinking" });
                            out.push(self.start(
                                id.clone(),
                                parent.clone(),
                                kind(String::new()),
                                now_ms,
                                None,
                            ));
                            if let Some(e) = self.complete(
                                &id,
                                ItemStatus::Completed,
                                Some(kind(capped(&full, ITEM_TEXT_LIMIT))),
                            ) {
                                out.push(e);
                            }
                        }
                    }
                }
                "tool_use" => {
                    let (Some(id), Some(name)) = (str_of(block, "id"), str_of(block, "name"))
                    else {
                        continue;
                    };
                    let input = block.get("input").cloned().unwrap_or(Value::Null);
                    self.tool_use(&id, &name, input, parent.clone(), now_ms, &mut out);
                }
                "redacted_thinking" => {}
                other => self.warn_once(&format!("content block {other:?}")),
            }
        }
        out
    }

    fn tool_use(
        &mut self,
        tool_use_id: &str,
        name: &str,
        input: Value,
        parent: Option<String>,
        now_ms: u64,
        out: &mut Vec<AgentEvent>,
    ) {
        if self.tool_items.contains_key(tool_use_id) || self.tool_items.len() >= 10_000 {
            return;
        }
        if name == "TodoWrite" {
            let kind = ItemKind::Todos {
                entries: tools::todo_entries(&input),
            };
            match self.todos.clone().filter(|id| self.open.contains_key(id)) {
                Some(id) => {
                    if let Some(open) = self.open.get_mut(&id) {
                        open.item.kind = kind;
                        out.push(AgentEvent::ItemUpdated {
                            item: open.item.clone(),
                        });
                    }
                }
                None => {
                    let id = self.fresh_id("todos");
                    out.push(self.start(id.clone(), parent, kind, now_ms, None));
                    self.todos = Some(id);
                }
            }
            self.tool_items.insert(tool_use_id.to_owned(), None);
            return;
        }
        // Claude Code keeps the plan it is writing in a file of its own, outside the project.
        // That is its notebook, not a change to the person's work: the plan itself is shown
        // as a `Plan` item when it asks to leave plan mode.
        if tools::is_file_change_tool(name) && tools::is_own_plan_file(&input) {
            self.tool_items.insert(tool_use_id.to_owned(), None);
            return;
        }
        // Claude Code looking up one of its own tools before using it: it reads nothing of
        // the person's and changes nothing, and the tool it finds is shown when it is used.
        if name == "ToolSearch" {
            self.tool_items.insert(tool_use_id.to_owned(), None);
            return;
        }
        match tools::start_kind(name, &input, &self.cwd) {
            Some(kind) => {
                let id = format!("t{}-{tool_use_id}", self.turn);
                if matches!(kind, ItemKind::SubAgent { .. }) {
                    self.sub_agents.insert(tool_use_id.to_owned());
                }
                out.push(self.start(
                    id.clone(),
                    parent,
                    kind,
                    now_ms,
                    Some((name.to_owned(), input)),
                ));
                self.tool_items.insert(tool_use_id.to_owned(), Some(id));
            }
            None => {
                self.tool_items.insert(tool_use_id.to_owned(), None);
            }
        }
    }

    /// The item id of the sub-agent started by the tool call `tool_use_id`, if it is one.
    fn sub_agent_item(&self, tool_use_id: &str) -> Option<String> {
        if !self.sub_agents.contains(tool_use_id) {
            return None;
        }
        self.tool_items.get(tool_use_id).cloned().flatten()
    }

    fn user(&mut self, v: &Value, now_ms: u64) -> Vec<AgentEvent> {
        let mut out = Vec::new();
        let Some(content) = v
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(Value::as_array)
        else {
            return out;
        };
        // A check of the goal that found it not met: Claude Code tells the model why, as a
        // message of its own making, and the model works on.
        if v.get("isSynthetic").and_then(Value::as_bool) == Some(true) {
            let said = content.iter().find_map(|b| str_of(b, "text"));
            if let Some((condition, why)) = said.as_deref().and_then(|s| goal_check(s, &self.goal))
            {
                self.goal_rounds += 1;
                self.goal_paused = false;
                if self.goal.is_none() {
                    self.goal = Some(condition.clone());
                }
                let round = self.goal_rounds;
                self.goal_item(
                    condition,
                    GoalState::NotYet,
                    Some(round),
                    Some(why),
                    &mut out,
                );
                return out;
            }
        }
        let results: Vec<&Value> = content
            .iter()
            .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))
            .collect();
        let structured = if results.len() == 1 {
            v.get("tool_use_result")
        } else {
            None
        };
        for block in results {
            let Some(tool_use_id) = str_of(block, "tool_use_id") else {
                continue;
            };
            let Some(Some(id)) = self.tool_items.get(&tool_use_id).cloned() else {
                continue;
            };
            let Some(open) = self.open.get(&id) else {
                continue;
            };
            let is_error = block
                .get("is_error")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let text = result_text(block.get("content").unwrap_or(&Value::Null));
            let input = open
                .tool
                .as_ref()
                .map(|(_, input)| input.clone())
                .unwrap_or(Value::Null);
            let status = if self.denied.contains(&tool_use_id) || (is_error && self.interrupting) {
                ItemStatus::Cancelled
            } else if is_error {
                ItemStatus::Failed
            } else {
                ItemStatus::Completed
            };
            let finished = tools::Finished {
                input: &input,
                text: &text,
                structured,
                is_error,
                duration_ms: Some(now_ms.saturating_sub(open.started_ms)),
                sub_agent_summary: self.sub_summaries.remove(&tool_use_id),
                sub_agent_model: self.sub_models.remove(&tool_use_id),
            };
            let kind = tools::finish_kind(&open.item.kind, &finished, &self.cwd);
            if let Some(e) = self.complete(&id, status, Some(kind)) {
                out.push(e);
            }
        }
        out
    }

    fn result(&mut self, v: &Value) -> Vec<AgentEvent> {
        let total = usage::cost_total(v);
        if !self.turn_active {
            self.cut_short = false;
            if total.is_some() {
                self.last_cost_total = total;
            }
            return Vec::new();
        }
        let mut out = vec![AgentEvent::Usage(usage::usage_of(
            v,
            self.model.as_deref(),
            self.context_used,
            self.last_cost_total,
        ))];
        if total.is_some() {
            self.last_cost_total = total;
        }
        if let Some(id) = str_of(v, "session_id") {
            if self.session_id.as_deref() != Some(id.as_str()) {
                self.session_id = Some(id.clone());
                out.push(AgentEvent::SessionStarted {
                    resume: Some(id),
                    model: self.model.clone(),
                });
            }
        }
        let outcome = if self.interrupting {
            TurnOutcome::Interrupted
        } else if v.get("is_error").and_then(Value::as_bool).unwrap_or(false)
            || str_of(v, "subtype").is_some_and(|s| s.starts_with("error"))
        {
            TurnOutcome::Failed {
                message: failure_message(v),
            }
        } else {
            TurnOutcome::Completed
        };
        // With a goal set, Claude Code only lets a turn end when its check finds the goal
        // met, or when it gives up checking (said just before, and the goal stays).
        if outcome == TurnOutcome::Completed && !self.goal_paused {
            if let Some(condition) = self.goal.take() {
                let round = self.goal_rounds + 1;
                self.goal_rounds = 0;
                self.goal_item(condition, GoalState::Met, Some(round), None, &mut out);
            }
        }
        self.goal_paused = false;
        // Where this turn ended, for a fork or a going-back to start from. A turn that
        // failed has no place worth starting from.
        if !matches!(outcome, TurnOutcome::Failed { .. }) {
            if let Some(mark) = self.last_written.take() {
                out.push(AgentEvent::Mark { mark });
            }
        }
        out.extend(self.close_turn(outcome));
        out
    }

    fn control_request(&mut self, v: &Value) -> Step {
        let mut step = Step::default();
        let Some(request_id) = str_of(v, "request_id") else {
            return step;
        };
        let req = v.get("request").cloned().unwrap_or(Value::Null);
        let subtype = str_of(&req, "subtype").unwrap_or_default();
        if subtype != "can_use_tool" {
            self.warn_once(&format!("control request {subtype:?}"));
            step.replies.push(error_reply(
                &request_id,
                "This app does not handle that request.",
            ));
            return step;
        }
        if !self.turn_active || self.pending.len() >= 100 {
            step.replies.push(reply(
                &request_id,
                serde_json::json!({"behavior": "deny", "message": "No one is there to answer this right now."}),
            ));
            return step;
        }
        let tool_name = str_of(&req, "tool_name").unwrap_or_default();
        let input = req.get("input").cloned().unwrap_or(Value::Null);
        let tool_use_id = str_of(&req, "tool_use_id");
        let item_id = tool_use_id
            .as_deref()
            .and_then(|t| self.tool_items.get(t).cloned().flatten());
        let parent_id = item_id
            .as_deref()
            .and_then(|id| self.open.get(id))
            .and_then(|o| o.item.parent_id.clone())
            .or_else(|| str_of(&req, "agent_id").and_then(|a| self.sub_agent_item(&a)));
        // Reading a file the person attached themselves: allowed without asking. Only a read,
        // and only of exactly that file.
        if tool_name == "Read"
            && str_of(&input, "file_path")
                .is_some_and(|p| self.attached.contains(&same_file_key(&p)))
        {
            step.replies.push(reply(
                &request_id,
                serde_json::json!({"behavior": "allow", "updatedInput": input}),
            ));
            return step;
        }
        match tool_name.as_str() {
            "AskUserQuestion" => {
                let questions = questions_of(&input);
                if questions.is_empty() {
                    step.replies.push(reply(
                        &request_id,
                        serde_json::json!({"behavior": "deny", "message": "The question could not be read."}),
                    ));
                    return step;
                }
                self.pending
                    .insert(request_id.clone(), Pending::Question { input, tool_use_id });
                step.events.push(AgentEvent::QuestionAsked {
                    request_id,
                    parent_id,
                    questions,
                });
            }
            "ExitPlanMode" => {
                let markdown = capped(
                    input
                        .get("plan")
                        .and_then(Value::as_str)
                        .unwrap_or_default(),
                    ITEM_TEXT_LIMIT,
                );
                if item_id.is_none() {
                    // The plan was asked for before its tool call was seen: show it anyway.
                    let id = self.fresh_id("plan");
                    step.events.push(self.start(
                        id.clone(),
                        parent_id.clone(),
                        ItemKind::Plan {
                            markdown: markdown.clone(),
                        },
                        0,
                        Some(("ExitPlanMode".into(), input.clone())),
                    ));
                    if let Some(t) = &tool_use_id {
                        self.tool_items.insert(t.clone(), Some(id));
                    }
                } else if let Some(open) = item_id.as_deref().and_then(|id| self.open.get_mut(id)) {
                    // The plan in the request is the one being asked about. The tool call
                    // seen earlier can carry an older plan from the same thread, so the
                    // plan shown is made to match what the person is approving.
                    let differs = !matches!(
                        &open.item.kind,
                        ItemKind::Plan { markdown: shown } if *shown == markdown
                    );
                    if differs && !markdown.is_empty() {
                        open.item.kind = ItemKind::Plan {
                            markdown: markdown.clone(),
                        };
                        step.events.push(AgentEvent::ItemUpdated {
                            item: open.item.clone(),
                        });
                    }
                }
                self.pending
                    .insert(request_id.clone(), Pending::Plan { input, tool_use_id });
                step.events.push(AgentEvent::ApprovalRequested {
                    request_id,
                    parent_id,
                    request: pp_protocol::timeline::ApprovalRequest::Plan { markdown },
                });
            }
            _ => {
                let request = requests::approval_for(&tool_name, &input, &req, &self.cwd);
                self.pending.insert(
                    request_id.clone(),
                    Pending::Permission {
                        tool_name,
                        input,
                        tool_use_id,
                        suggestions: req
                            .get("permission_suggestions")
                            .cloned()
                            .unwrap_or(Value::Null),
                    },
                );
                step.events.push(AgentEvent::ApprovalRequested {
                    request_id,
                    parent_id,
                    request,
                });
            }
        }
        step
    }

    // ----- items -------------------------------------------------------------------------

    fn start(
        &mut self,
        id: String,
        parent_id: Option<String>,
        kind: ItemKind,
        now_ms: u64,
        tool: Option<(String, Value)>,
    ) -> AgentEvent {
        let item = AgentItem {
            id: id.clone(),
            parent_id,
            status: ItemStatus::InProgress,
            kind,
        };
        self.order.push(id.clone());
        self.open.insert(
            id,
            Open {
                item: item.clone(),
                text: Growing::new(),
                started_ms: now_ms,
                tool,
            },
        );
        AgentEvent::ItemStarted { item }
    }

    /// Complete an open item, with `kind` as its final form (else as it is, with any streamed
    /// text filled in).
    fn complete(
        &mut self,
        id: &str,
        status: ItemStatus,
        kind: Option<ItemKind>,
    ) -> Option<AgentEvent> {
        let open = self.open.remove(id)?;
        self.order.retain(|o| o != id);
        let mut item = open.item;
        item.status = status;
        item.kind = match kind {
            Some(k) => k,
            None => match item.kind {
                ItemKind::AssistantMessage { .. } => ItemKind::AssistantMessage {
                    text: open.text.as_str().to_owned(),
                },
                ItemKind::Reasoning { .. } => ItemKind::Reasoning {
                    text: open.text.as_str().to_owned(),
                },
                other => other,
            },
        };
        Some(AgentEvent::ItemCompleted { item })
    }

    fn notice_item(&mut self, text: String, out: &mut Vec<AgentEvent>) {
        if !self.turn_active {
            return;
        }
        let id = self.fresh_id("notice");
        out.push(self.start(
            id.clone(),
            None,
            ItemKind::Notice {
                text: String::new(),
            },
            0,
            None,
        ));
        if let Some(e) = self.complete(&id, ItemStatus::Completed, Some(ItemKind::Notice { text }))
        {
            out.push(e);
        }
    }

    fn goal_item(
        &mut self,
        condition: String,
        state: GoalState,
        round: Option<u32>,
        detail: Option<String>,
        out: &mut Vec<AgentEvent>,
    ) {
        if !self.turn_active {
            return;
        }
        let kind = ItemKind::Goal {
            condition,
            state,
            round,
            detail,
        };
        let id = self.fresh_id("goal");
        out.push(self.start(id.clone(), None, kind.clone(), 0, None));
        if let Some(e) = self.complete(&id, ItemStatus::Completed, Some(kind)) {
            out.push(e);
        }
    }

    fn warn_once(&mut self, what: &str) {
        if self.warned.len() < WARN_LIMIT && self.warned.insert(what.to_owned()) {
            tracing::warn!("claude: skipped {what}, which this app does not know");
        }
    }
}

/// Is this a line of the main conversation (not a sub-agent's)?
fn is_main(v: &Value) -> bool {
    v.get("parent_tool_use_id")
        .map(Value::is_null)
        .unwrap_or(true)
}

fn str_of(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// Words for a turn that ended in error, from what Claude Code said.
fn failure_message(v: &Value) -> String {
    if let Some(text) = v
        .get("result")
        .and_then(Value::as_str)
        .filter(|t| !t.trim().is_empty())
    {
        return crate::text::short(text, 2000);
    }
    let errors: Vec<String> = v
        .get("errors")
        .and_then(Value::as_array)
        .map(|es| {
            es.iter()
                .filter_map(Value::as_str)
                .filter(|e| !e.starts_with("[ede_diagnostic]"))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    if !errors.is_empty() {
        return crate::text::short(&errors.join(" "), 2000);
    }
    match v.get("subtype").and_then(Value::as_str) {
        Some("error_max_turns") => {
            "Claude Code stopped: it reached its limit of steps for one message.".into()
        }
        Some("error_max_budget_usd") => {
            "Claude Code stopped: it reached its spending limit.".into()
        }
        _ => "Claude Code stopped this turn with an error.".into(),
    }
}

/// Does this line say the conversation to resume does not exist? (Claude Code prints such a
/// `result` and exits, before anything else.)
pub fn is_unknown_conversation(v: &Value) -> bool {
    v.get("type").and_then(Value::as_str) == Some("result")
        && v.get("errors")
            .and_then(Value::as_array)
            .map(|es| {
                es.iter()
                    .filter_map(Value::as_str)
                    .any(|e| e.contains("No conversation found"))
            })
            .unwrap_or(false)
}

/// One spelling for a path, so the same file named two ways is seen as the same: forward
/// slashes, and no capitals (Windows drives and folders are named in either case).
fn same_file_key(path: &str) -> String {
    path.replace('\\', "/").to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    use pp_provider::testing::check_stream_turns;
    use serde_json::json;

    fn run(t: &mut Translator, lines: &[Value]) -> Vec<AgentEvent> {
        let mut out = Vec::new();
        for (n, l) in lines.iter().enumerate() {
            out.extend(t.on_line(l, n as u64).events);
        }
        out
    }

    fn goals(ev: &[AgentEvent]) -> Vec<(GoalState, Option<u32>)> {
        ev.iter()
            .filter_map(|e| match e {
                AgentEvent::ItemCompleted { item } => match &item.kind {
                    ItemKind::Goal { state, round, .. } => Some((*state, *round)),
                    _ => None,
                },
                _ => None,
            })
            .collect()
    }

    /// The lines are Claude Code 2.1.332's own, cut down, for `/goal <condition>`.
    #[test]
    fn a_goal_is_set_checked_and_met() {
        let said = |text: &str| json!({"type": "assistant", "message": {"id": text, "model": "claude-haiku-5-5", "content": [{"type": "text", "text": text}]}});
        let check = json!({"type": "user", "isSynthetic": true, "message": {"role": "user", "content": [
            {"type": "text", "text": "Stop hook feedback:\n[notes has [a]: b in it]: notes.txt holds only one line."}]}});
        let mut t = Translator::new("/p");
        let mut ev = t.begin_turn();
        ev.extend(run(
            &mut t,
            &[
                json!({"type": "assistant", "local_command_run": true, "message": {"id": "s", "model": "<synthetic>",
                    "content": [{"type": "text", "text": "Goal set: notes has [a]: b in it"}]}}),
                said("first line added"),
                check.clone(),
                said("second line added"),
                check,
                said("third line added, the goal is met"),
                json!({"type": "result", "subtype": "success", "is_error": false, "terminal_reason": "completed"}),
            ],
        ));
        assert_eq!(check_stream_turns(&ev, 1), Ok(()));
        assert_eq!(
            goals(&ev),
            vec![
                (GoalState::Set, None),
                (GoalState::NotYet, Some(1)),
                (GoalState::NotYet, Some(2)),
                (GoalState::Met, Some(3)),
            ]
        );
        let why = pp_provider::testing::items_of(&ev)
            .into_iter()
            .find_map(|i| match &i.kind {
                ItemKind::Goal {
                    condition,
                    detail: Some(d),
                    ..
                } => Some((condition.clone(), d.clone())),
                _ => None,
            })
            .unwrap();
        assert_eq!(why.0, "notes has [a]: b in it");
        assert_eq!(why.1, "notes.txt holds only one line.");
        // The goal is over: the next turn's end says nothing of it.
        let mut ev = t.begin_turn();
        ev.extend(run(
            &mut t,
            &[said("hi"), json!({"type": "result", "subtype": "success"})],
        ));
        assert!(goals(&ev).is_empty());
    }

    #[test]
    fn a_goal_claude_code_gave_up_checking_stays_until_cleared() {
        let check = json!({"type": "user", "isSynthetic": true, "message": {"role": "user", "content": [
            {"type": "text", "text": "Stop hook feedback:\n[never.txt says done]: it does not exist."}]}});
        let mut t = Translator::new("/p");
        let mut ev = t.begin_turn();
        ev.extend(run(
            &mut t,
            &[
                json!({"type": "assistant", "message": {"id": "s", "model": "<synthetic>",
                    "content": [{"type": "text", "text": "Goal set: never.txt says done"}]}}),
                check.clone(),
                json!({"type": "system", "subtype": "notification", "key": "stop-hook-block-cap",
                    "text": "A hook blocked the turn from ending 9 consecutive times"}),
                json!({"type": "result", "subtype": "success", "is_error": false}),
            ],
        ));
        assert_eq!(
            goals(&ev),
            vec![
                (GoalState::Set, None),
                (GoalState::NotYet, Some(1)),
                (GoalState::Paused, Some(1))
            ]
        );
        // An interrupted turn says nothing; the next check carries on counting.
        let mut ev = t.begin_turn();
        ev.extend(run(&mut t, &[check]));
        t.interrupt_requested();
        ev.extend(run(
            &mut t,
            &[json!({"type": "result", "subtype": "success"})],
        ));
        assert_eq!(goals(&ev), vec![(GoalState::NotYet, Some(2))]);
        let mut ev = t.begin_turn();
        ev.extend(run(
            &mut t,
            &[
                json!({"type": "assistant", "message": {"id": "c", "model": "<synthetic>",
                    "content": [{"type": "text", "text": "Goal cleared: never.txt says done"}]}}),
                json!({"type": "result", "subtype": "success"}),
            ],
        ));
        assert_eq!(goals(&ev), vec![(GoalState::Cleared, None)]);
    }

    #[test]
    fn a_line_out_of_a_turn_is_ignored_and_unknown_types_are_skipped() {
        let mut t = Translator::new("/p");
        let ev = run(
            &mut t,
            &[
                json!({"type": "assistant", "message": {"id": "m", "content": [{"type": "text", "text": "hi"}]}}),
                json!({"type": "brand_new_thing"}),
                json!({"no": "type"}),
            ],
        );
        assert!(ev.is_empty());
    }

    #[test]
    fn an_interrupt_cancels_what_is_open_and_ends_the_turn_once() {
        let mut t = Translator::new("/p");
        let mut ev = t.begin_turn();
        ev.extend(run(
            &mut t,
            &[json!({"type": "assistant", "message": {"id": "m", "content": [
                {"type": "tool_use", "id": "tu1", "name": "Bash", "input": {"command": "sleep 9"}}]}})],
        ));
        t.interrupt_requested();
        ev.extend(t.end_turn(TurnOutcome::Interrupted));
        // A late result changes nothing.
        ev.extend(run(
            &mut t,
            &[json!({"type": "result", "subtype": "error_during_execution", "is_error": true})],
        ));
        assert_eq!(check_stream_turns(&ev, 1), Ok(()));
        let ItemStatus::Cancelled = pp_provider::testing::items_of(&ev)[0].status else {
            panic!("{ev:?}")
        };
    }

    #[test]
    fn a_dying_program_fails_the_turn_and_closes() {
        let mut t = Translator::new("/p");
        let mut ev = t.begin_turn();
        ev.extend(t.process_ended(Some("Claude Code stopped unexpectedly.".into())));
        assert_eq!(check_stream_turns(&ev, 1), Ok(()));
        assert!(matches!(
            ev.last(),
            Some(AgentEvent::Closed { error: Some(_) })
        ));
    }

    #[test]
    fn a_permission_request_outside_a_turn_is_refused_at_once() {
        let mut t = Translator::new("/p");
        let step = t.on_line(
            &json!({"type": "control_request", "request_id": "r", "request": {"subtype": "can_use_tool", "tool_name": "Bash", "input": {}}}),
            0,
        );
        assert!(step.events.is_empty());
        assert_eq!(step.replies[0]["response"]["response"]["behavior"], "deny");
    }

    #[test]
    fn a_request_the_program_gives_up_is_taken_away_once() {
        let mut t = Translator::new("/p");
        t.begin_turn();
        t.on_line(
            &json!({"type": "control_request", "request_id": "r", "request": {"subtype": "can_use_tool", "tool_name": "Bash", "input": {"command": "ls"}}}),
            0,
        );
        let cancel = json!({"type": "control_cancel_request", "request_id": "r"});
        let step = t.on_line(&cancel, 0);
        assert!(
            matches!(&step.events[..], [AgentEvent::RequestWithdrawn { request_id }] if request_id == "r")
        );
        assert!(t.on_line(&cancel, 0).events.is_empty());
    }

    #[test]
    fn unknown_control_requests_get_an_error_reply() {
        let mut t = Translator::new("/p");
        let step = t.on_line(
            &json!({"type": "control_request", "request_id": "r", "request": {"subtype": "hook_callback"}}),
            0,
        );
        assert_eq!(step.replies[0]["response"]["subtype"], "error");
    }

    #[test]
    fn the_unknown_conversation_result_is_recognised() {
        assert!(is_unknown_conversation(
            &json!({"type": "result", "subtype": "error_during_execution",
            "errors": ["No conversation found with session ID: x"]})
        ));
        assert!(!is_unknown_conversation(
            &json!({"type": "result", "errors": []})
        ));
    }
    #[test]
    fn the_agents_own_plan_file_is_not_a_change_to_the_project() {
        let mut t = Translator::new("/p");
        let mut ev = t.begin_turn();
        ev.extend(run(
            &mut t,
            &[
                json!({"type": "assistant", "message": {"id": "m", "content": [
                    {"type": "tool_use", "id": "plan", "name": "Write", "input": {"file_path": "C:\\Users\\someone\\.claude\\plans\\a-plan.md", "content": "1. do it"}},
                    {"type": "tool_use", "id": "real", "name": "Write", "input": {"file_path": "/p/src/new.rs", "content": "fn main() {}"}}]}}),
                json!({"type": "user", "message": {"content": [
                    {"type": "tool_result", "tool_use_id": "plan", "content": "ok"},
                    {"type": "tool_result", "tool_use_id": "real", "content": "ok"}]}}),
            ],
        ));
        ev.extend(t.end_turn(TurnOutcome::Completed));
        assert_eq!(check_stream_turns(&ev, 1), Ok(()));
        let items = pp_provider::testing::items_of(&ev);
        let changed: Vec<String> = items
            .iter()
            .filter_map(|i| match &i.kind {
                ItemKind::FileChange { changes } => {
                    Some(changes.iter().map(|c| c.path.clone()).collect::<Vec<_>>())
                }
                _ => None,
            })
            .flatten()
            .collect();
        assert_eq!(changed, vec!["src/new.rs".to_owned()], "{items:?}");
    }

    #[test]
    fn a_file_the_person_attached_is_read_without_asking() {
        let mut t = Translator::new("/p");
        t.note_attached("C:\\Data\\attachments\\t1\\abc-spec.pdf");
        let mut ev = t.begin_turn();
        let ask = |id: &str, tool: &str, path: &str| {
            json!({"type": "control_request", "request_id": id, "request": {
                "subtype": "can_use_tool", "tool_name": tool, "tool_use_id": id,
                "input": {"file_path": path}}})
        };
        // Claude Code names the same file with other slashes and another case of the drive.
        let step = t.on_line(&ask("r1", "Read", "c:/Data/attachments/t1/abc-spec.pdf"), 0);
        assert_eq!(step.replies.len(), 1, "{:?}", step.replies);
        assert_eq!(
            step.replies[0]["response"]["response"]["behavior"], "allow",
            "{:?}",
            step.replies
        );
        ev.extend(step.events);
        // Another file beside it, and writing to the attached one, are still asked about.
        for (id, tool, path) in [
            ("r2", "Read", "C:\\Data\\attachments\\t1\\other.pdf"),
            ("r3", "Write", "C:\\Data\\attachments\\t1\\abc-spec.pdf"),
        ] {
            let step = t.on_line(&ask(id, tool, path), 0);
            assert!(step.replies.is_empty(), "{id}: {:?}", step.replies);
            ev.extend(step.events);
        }
        let asked = ev
            .iter()
            .filter(|e| matches!(e, AgentEvent::ApprovalRequested { .. }))
            .count();
        assert_eq!(asked, 2, "{ev:?}");
    }

    #[test]
    fn the_plan_shown_is_the_plan_being_approved() {
        // Seen with the real program: a second plan in one thread came with the first
        // plan's text in the tool call and the new plan only in the request for approval.
        let mut t = Translator::new("/p");
        let mut ev = t.begin_turn();
        ev.extend(run(
            &mut t,
            &[
                json!({"type": "assistant", "message": {"id": "m", "content": [
                    {"type": "tool_use", "id": "look", "name": "ToolSearch", "input": {"query": "select:ExitPlanMode"}},
                    {"type": "tool_use", "id": "tu1", "name": "ExitPlanMode", "input": {"plan": "the old plan"}}]}}),
                json!({"type": "control_request", "request_id": "r1", "request": {
                    "subtype": "can_use_tool", "tool_name": "ExitPlanMode", "tool_use_id": "tu1",
                    "input": {"plan": "the new plan"}}}),
            ],
        ));
        let plans: Vec<&str> = ev
            .iter()
            .filter_map(|e| match e {
                AgentEvent::ItemStarted { item } | AgentEvent::ItemUpdated { item } => {
                    match &item.kind {
                        ItemKind::Plan { markdown } => Some(markdown.as_str()),
                        _ => None,
                    }
                }
                _ => None,
            })
            .collect();
        assert_eq!(plans.last(), Some(&"the new plan"), "{ev:?}");
        let asked = ev.iter().any(|e| {
            matches!(e, AgentEvent::ApprovalRequested {
                request: pp_protocol::timeline::ApprovalRequest::Plan { markdown }, ..
            } if markdown == "the new plan")
        });
        assert!(asked, "{ev:?}");
        let looked_up = ev.iter().any(|e| {
            matches!(e, AgentEvent::ItemStarted { item }
                if matches!(&item.kind, ItemKind::Tool { name, .. } if name == "ToolSearch"))
        });
        assert!(!looked_up, "its own tool lookup is not shown: {ev:?}");
    }

    #[test]
    fn a_command_is_timed_from_the_yes_not_from_the_ask() {
        let mut t = Translator::new("/p");
        let mut ev = t.begin_turn();
        ev.extend(t.on_line(
            &json!({"type": "assistant", "message": {"id": "m", "content": [
                {"type": "tool_use", "id": "tu1", "name": "Bash", "input": {"command": "npm test"}}]}}),
            1_000,
        ).events);
        // The person takes twenty seconds to say yes; the command then runs for half a second.
        t.note_approved("tu1", 21_000);
        ev.extend(
            t.on_line(
                &json!({"type": "user", "message": {"content": [
                {"type": "tool_result", "tool_use_id": "tu1", "content": "ok"}]}}),
                21_500,
            )
            .events,
        );
        ev.extend(t.end_turn(TurnOutcome::Completed));
        let items = pp_provider::testing::items_of(&ev);
        let ItemKind::Command { duration_ms, .. } = &items[0].kind else {
            panic!("{items:?}")
        };
        assert_eq!(*duration_ms, Some(500));
    }
}

/// The most of a goal's condition, or of a check's reason, that is kept.
const GOAL_LIMIT: usize = 4000;

/// A goal check that came out "not met", from the message Claude Code sends the model:
/// `Stop hook feedback:\n[<condition>]: <why>`. The condition and the reason.
fn goal_check(said: &str, goal: &Option<String>) -> Option<(String, String)> {
    let rest = said.strip_prefix("Stop hook feedback:")?.trim_start();
    let rest = rest.strip_prefix('[')?;
    let (condition, why) = match goal {
        // The condition may hold "]: " itself, so the known one is matched whole.
        Some(g) if rest.starts_with(g.as_str()) && rest[g.len()..].starts_with("]: ") => {
            (g.clone(), &rest[g.len() + 3..])
        }
        _ => {
            let (c, w) = rest.split_once("]: ")?;
            (crate::text::short(c, GOAL_LIMIT), w)
        }
    };
    Some((condition, crate::text::short(why.trim(), GOAL_LIMIT)))
}
