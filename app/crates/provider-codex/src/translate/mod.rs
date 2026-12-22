//! The translation from `codex app-server`'s messages to the app's [`AgentEvent`]s, as a
//! plain state machine: messages in, events and replies out. No process, no I/O, no clock;
//! the session feeds it and carries out what it returns.
//!
//! What it holds to (the rules of `pp_provider`):
//!
//! * One `TurnCompleted` per turn the session began ([`Translator::begin_turn`]), from
//!   `turn/completed`, [`Translator::process_died`] or [`Translator::close_events`],
//!   whichever comes first. Before it, every item still open is completed (`Cancelled` when
//!   the turn was interrupted, `Failed` when it failed).
//! * Item ids are Codex's own, prefixed with the turn's number (Codex's ids are only known to
//!   be unique within a thread) and, for items of a helper agent's thread, that thread's id.
//! * A notification it does not know is logged once per method and skipped; an item type it
//!   does not know becomes a `Tool`; a request of the program's it does not serve is refused
//!   with a JSON-RPC error so the program never waits on it.

pub mod diff;
pub mod items;
pub mod limits;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;

use pp_protocol::timeline::{
    Answer, ApprovalDecision, ApprovalRequest, DeltaField, ItemKind, ItemStatus, Question,
    QuestionOption, TodoEntry, TodoStatus,
};
use pp_provider::{AgentEvent, AgentItem, TurnOutcome};
use serde_json::{json, Value};

use crate::rpc::METHOD_NOT_FOUND;
use items::{CUT_NOTE, OUTPUT_CAP};
use limits::{Breakdown, TokenUsage};

/// The most notices kept while no turn is running (shown when the next one starts).
const MAX_QUEUED_NOTICES: usize = 16;
/// The most helper-agent threads remembered.
const MAX_CHILD_THREADS: usize = 64;
/// The most text an assistant message or reasoning keeps while it streams.
const TEXT_CAP: usize = 4 * OUTPUT_CAP;

/// Notifications that are understood and deliberately not shown.
const QUIET: &[&str] = &[
    "thread/started",
    "thread/status/changed",
    "thread/name/updated",
    "thread/settings/updated",
    "thread/archived",
    "thread/unarchived",
    "thread/closed",
    "thread/readState/changed",
    "thread/goal/updated",
    "thread/goal/cleared",
    "thread/queue/changed",
    "thread/compacted",
    "turn/diff/updated",
    "turn/moderationMetadata",
    "item/fileChange/outputDelta",
    "item/commandExecution/terminalInteraction",
    "item/autoApprovalReview/started",
    "item/autoApprovalReview/completed",
    "hook/started",
    "hook/completed",
    "rawResponseItem/completed",
    "rawResponse/completed",
    "account/updated",
    "account/login/completed",
    "app/list/updated",
    "skills/changed",
    "mcpServer/startupStatus/updated",
    "mcpServer/oauthLogin/completed",
    "fs/changed",
    "remoteControl/status/changed",
    "model/verification",
    "model/safetyBuffering/updated",
    "modelProvider/authRecoveryStarted",
    "modelProvider/authRecoveryCompleted",
    "windowsSandbox/setupCompleted",
];

/// The notice shown when the conversation to resume is gone and a new one was started.
pub const RESUME_LOST_NOTICE: &str =
    "Codex no longer has the earlier conversation, so this is a new one.";

/// What the session must do.
#[derive(Debug, Clone, PartialEq)]
pub enum Out {
    /// Send this on the session's sink.
    Event(AgentEvent),
    /// Answer the program's request `id` with `result`.
    Reply { id: Value, result: Value },
    /// Refuse the program's request `id`.
    ReplyError {
        id: Value,
        code: i64,
        message: String,
    },
}

/// The answer to an approval, ready to send.
#[derive(Debug, Clone, PartialEq)]
pub struct ApprovalReply {
    /// The program's request id.
    pub rpc_id: Value,
    pub result: Value,
    /// What the person said along with "no": Codex's decline carries no message, so the
    /// session passes it on as steering input (or with the next message).
    pub steer: Option<String>,
}

#[derive(Debug, Clone)]
enum Asked {
    Command,
    FileChange,
    Permissions { requested: Value },
    Question { ids: Vec<String> },
}

#[derive(Debug, Clone)]
struct PendingRequest {
    rpc_id: Value,
    asked: Asked,
}

#[derive(Debug, Clone)]
struct Open {
    kind: ItemKind,
    parent: Option<String>,
    /// Bytes of output streamed so far (commands and tools).
    streamed: usize,
    cut: bool,
    /// Reasoning: a summary delta has been seen, so raw reasoning deltas are not streamed.
    summary_seen: bool,
}

#[derive(Debug, Clone, Default)]
struct Turn {
    codex_id: Option<String>,
    todos: Option<(String, Vec<TodoEntry>)>,
    last_error: Option<String>,
    /// The thread's token total when this turn began.
    base: Option<Breakdown>,
}

/// See the module docs.
#[derive(Debug)]
pub struct Translator {
    cwd: PathBuf,
    thread: Option<String>,
    turn_no: u32,
    turn: Option<Turn>,
    open: HashMap<String, Open>,
    /// Open item ids, in the order they started.
    order: Vec<String>,
    /// `(thread, codex id)` to our id, for the running turn.
    ids: HashMap<(String, String), String>,
    /// Our ids of this turn's items that are over (or not shown).
    done: HashSet<String>,
    /// A helper agent's thread id to our id of the item that spawned it.
    children: HashMap<String, String>,
    pending: HashMap<String, PendingRequest>,
    request_seq: u64,
    anon_seq: u64,
    notice_seq: u64,
    notices: VecDeque<String>,
    warned: HashSet<String>,
    latest_total: Option<Breakdown>,
}

impl Translator {
    /// `cwd` is the session's working directory: paths inside it are shown relative.
    pub fn new(cwd: PathBuf) -> Self {
        Translator {
            cwd,
            thread: None,
            turn_no: 0,
            turn: None,
            open: HashMap::new(),
            order: Vec::new(),
            ids: HashMap::new(),
            done: HashSet::new(),
            children: HashMap::new(),
            pending: HashMap::new(),
            request_seq: 0,
            anon_seq: 0,
            notice_seq: 0,
            notices: VecDeque::new(),
            warned: HashSet::new(),
            latest_total: None,
        }
    }

    /// The conversation's thread, from `thread/start` or `thread/resume`.
    pub fn set_thread(&mut self, thread_id: &str) {
        self.thread = Some(thread_id.to_owned());
    }

    pub fn thread_id(&self) -> Option<&str> {
        self.thread.as_deref()
    }

    /// Whether a turn is running (begun and not yet completed).
    pub fn turn_open(&self) -> bool {
        self.turn.is_some()
    }

    /// The running turn's id as Codex knows it, once known.
    pub fn codex_turn_id(&self) -> Option<&str> {
        self.turn.as_ref().and_then(|t| t.codex_id.as_deref())
    }

    /// Show `text` as a notice in the next turn (or now, if one is running).
    pub fn queue_notice(&mut self, text: impl Into<String>) -> Vec<Out> {
        self.notice(text.into())
    }

    /// The session is about to send `turn/start`.
    pub fn begin_turn(&mut self) {
        self.turn_no += 1;
        self.ids.clear();
        self.done.clear();
        self.turn = Some(Turn {
            base: self.latest_total,
            ..Turn::default()
        });
    }

    /// `turn/start` failed: the turn never began, and nothing is sent for it.
    pub fn abort_turn(&mut self) {
        self.turn = None;
    }

    /// The answer to `turn/start`: `{turn: {id, ...}}`.
    pub fn turn_accepted(&mut self, result: &Value) -> Vec<Out> {
        if let Some(turn) = self.turn.as_mut() {
            if turn.codex_id.is_none() {
                turn.codex_id = result
                    .pointer("/turn/id")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
            }
        }
        self.flush_notices()
    }

    /// One notification from the program.
    pub fn on_notification(&mut self, method: &str, params: &Value) -> Vec<Out> {
        let thread = params
            .get("threadId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        match method {
            "turn/started" => {
                if self.is_main(&thread) {
                    if let Some(turn) = self.turn.as_mut() {
                        if turn.codex_id.is_none() {
                            turn.codex_id = params
                                .pointer("/turn/id")
                                .and_then(Value::as_str)
                                .map(str::to_owned);
                        }
                    }
                    return self.flush_notices();
                }
                Vec::new()
            }
            "turn/completed" => {
                if !self.is_main(&thread) || self.turn.is_none() {
                    return Vec::new();
                }
                let outcome = self.outcome_of(params.get("turn").unwrap_or(&Value::Null));
                events(self.finish_turn(outcome))
            }
            "item/started" => match params.get("item") {
                Some(item) => self.item_started(&thread, item),
                None => Vec::new(),
            },
            "item/completed" => match params.get("item") {
                Some(item) => self.item_completed(&thread, item),
                None => Vec::new(),
            },
            "item/agentMessage/delta" => self.text_delta(
                &thread,
                params,
                ItemKind::AssistantMessage {
                    text: String::new(),
                },
            ),
            "item/plan/delta" => self.text_delta(
                &thread,
                params,
                ItemKind::Plan {
                    markdown: String::new(),
                },
            ),
            "item/reasoning/summaryTextDelta" => {
                let out = self.text_delta(
                    &thread,
                    params,
                    ItemKind::Reasoning {
                        text: String::new(),
                    },
                );
                if let Some(id) = self.existing_id(&thread, params) {
                    if let Some(o) = self.open.get_mut(&id) {
                        o.summary_seen = true;
                    }
                }
                out
            }
            "item/reasoning/summaryPartAdded" => {
                let index = params
                    .get("summaryIndex")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                let has_text = self
                    .existing_id(&thread, params)
                    .and_then(|id| self.open.get(&id))
                    .is_some_and(
                        |o| matches!(&o.kind, ItemKind::Reasoning { text } if !text.is_empty()),
                    );
                if index > 0 && has_text {
                    let p = json!({"itemId": params.get("itemId"), "delta": "\n\n"});
                    return self.text_delta(
                        &thread,
                        &p,
                        ItemKind::Reasoning {
                            text: String::new(),
                        },
                    );
                }
                Vec::new()
            }
            "item/reasoning/textDelta" => {
                let summarised = self
                    .existing_id(&thread, params)
                    .and_then(|id| self.open.get(&id))
                    .is_some_and(|o| o.summary_seen);
                if summarised {
                    return Vec::new();
                }
                self.text_delta(
                    &thread,
                    params,
                    ItemKind::Reasoning {
                        text: String::new(),
                    },
                )
            }
            "item/commandExecution/outputDelta" => {
                let text = params.get("delta").and_then(Value::as_str).unwrap_or("");
                self.output_delta(&thread, params, text)
            }
            "item/mcpToolCall/progress" => {
                let text = params.get("message").and_then(Value::as_str).unwrap_or("");
                if text.is_empty() {
                    return Vec::new();
                }
                self.output_delta(&thread, params, &format!("{text}\n"))
            }
            "item/fileChange/patchUpdated" => self.patch_updated(&thread, params),
            "turn/plan/updated" => {
                if self.is_main(&thread) {
                    self.plan_updated(params)
                } else {
                    Vec::new()
                }
            }
            "thread/tokenUsage/updated" => {
                if self.is_main(&thread) {
                    self.token_usage(params)
                } else {
                    Vec::new()
                }
            }
            "account/rateLimits/updated" => limits::rate_limits(params)
                .map(|r| vec![Out::Event(AgentEvent::RateLimits(r))])
                .unwrap_or_default(),
            "error" => {
                let message = error_message(params.get("error"))
                    .unwrap_or_else(|| "Codex ran into a problem.".into());
                if params.get("willRetry").and_then(Value::as_bool) == Some(true) {
                    self.notice(format!("{} Codex is trying again.", sentence(&message)))
                } else {
                    if let Some(turn) = self.turn.as_mut() {
                        turn.last_error = Some(message);
                    }
                    Vec::new()
                }
            }
            "warning"
            | "configWarning"
            | "deprecationNotice"
            | "guardianWarning"
            | "windows/worldWritableWarning" => {
                let text = ["message", "summary", "details"]
                    .iter()
                    .find_map(|k| params.get(*k).and_then(Value::as_str))
                    .filter(|t| !t.trim().is_empty());
                match text {
                    Some(t) => self.notice(sentence(t)),
                    None => {
                        self.warn_once(method);
                        Vec::new()
                    }
                }
            }
            "model/rerouted" => {
                let to = ["toModel", "to", "model"]
                    .iter()
                    .find_map(|k| params.get(*k).and_then(Value::as_str));
                self.notice(match to {
                    Some(m) => format!("Codex switched this turn to the model {m}."),
                    None => "Codex switched this turn to another model.".into(),
                })
            }
            "serverRequest/resolved" => {
                if let Some(rid) = params.get("requestId") {
                    self.pending.retain(|_, p| &p.rpc_id != rid);
                }
                Vec::new()
            }
            m if QUIET.contains(&m) => Vec::new(),
            other => {
                self.warn_once(other);
                Vec::new()
            }
        }
    }

    /// One request from the program (it waits for an answer).
    pub fn on_request(&mut self, id: Value, method: &str, params: &Value) -> Vec<Out> {
        let thread = params
            .get("threadId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let item_id = params.get("itemId").and_then(Value::as_str).unwrap_or("");
        let target = self.ids.get(&(thread.clone(), item_id.to_owned())).cloned();
        let parent = target
            .as_ref()
            .and_then(|t| self.open.get(t))
            .and_then(|o| o.parent.clone())
            .or_else(|| self.parent_of(&thread));
        let reason = params
            .get("reason")
            .and_then(Value::as_str)
            .filter(|r| !r.trim().is_empty())
            .map(str::to_owned);

        match method {
            "item/commandExecution/requestApproval" => {
                let from_item =
                    target
                        .as_ref()
                        .and_then(|t| self.open.get(t))
                        .and_then(|o| match &o.kind {
                            ItemKind::Command { command, .. } if !command.is_empty() => {
                                Some(command.clone())
                            }
                            _ => None,
                        });
                let command = params
                    .get("command")
                    .and_then(Value::as_str)
                    .filter(|c| !c.is_empty())
                    .map(str::to_owned)
                    .or(from_item)
                    .unwrap_or_else(|| "a command".into());
                let reason = reason.or_else(|| command_reason(params));
                let request = ApprovalRequest::Command {
                    command,
                    cwd: params
                        .get("cwd")
                        .and_then(Value::as_str)
                        .map(|c| diff::display_path(c, &self.cwd)),
                    reason,
                };
                self.ask(id, Asked::Command, parent, request)
            }
            "item/fileChange/requestApproval" => {
                let changes = target
                    .as_ref()
                    .and_then(|t| self.open.get(t))
                    .and_then(|o| match &o.kind {
                        ItemKind::FileChange { changes } => Some(changes.clone()),
                        _ => None,
                    })
                    .unwrap_or_default();
                let reason = reason.or_else(|| {
                    params.get("grantRoot").and_then(Value::as_str).map(|r| {
                        format!("Codex asks to write under {r} for the rest of the session.")
                    })
                });
                self.ask(
                    id,
                    Asked::FileChange,
                    parent,
                    ApprovalRequest::FileChange { changes, reason },
                )
            }
            "item/permissions/requestApproval" => {
                let requested = params.get("permissions").cloned().unwrap_or(json!({}));
                let request = ApprovalRequest::Tool {
                    name: "request_permissions".into(),
                    server: None,
                    input: requested.clone(),
                    reason,
                };
                self.ask(id, Asked::Permissions { requested }, parent, request)
            }
            "item/tool/requestUserInput" => {
                let questions: Vec<Question> = params
                    .get("questions")
                    .and_then(Value::as_array)
                    .map(|qs| qs.iter().map(question).collect())
                    .unwrap_or_default();
                if questions.is_empty() {
                    return vec![Out::Reply {
                        id,
                        result: json!({ "answers": {} }),
                    }];
                }
                self.request_seq += 1;
                let request_id = format!("codex-question-{}", self.request_seq);
                self.pending.insert(
                    request_id.clone(),
                    PendingRequest {
                        rpc_id: id,
                        asked: Asked::Question {
                            ids: questions.iter().map(|q| q.id.clone()).collect(),
                        },
                    },
                );
                vec![Out::Event(AgentEvent::QuestionAsked {
                    request_id,
                    parent_id: parent,
                    questions,
                })]
            }
            "mcpServer/elicitation/request" => {
                let mut out = vec![Out::Reply {
                    id,
                    result: json!({ "action": "decline" }),
                }];
                out.extend(self.notice(
                    "An MCP server asked for input, which this app can't show yet, so it was declined."
                        .into(),
                ));
                out
            }
            "item/tool/call" => vec![Out::Reply {
                id,
                result: json!({
                    "success": false,
                    "errorMessage": "This app does not provide that tool."
                }),
            }],
            other => {
                self.warn_once(&format!("request {other}"));
                vec![Out::ReplyError {
                    id,
                    code: METHOD_NOT_FOUND,
                    message: format!("This client does not handle {other}."),
                }]
            }
        }
    }

    /// The answer to an approval the person gave.
    pub fn approval_reply(
        &mut self,
        request_id: &str,
        decision: &ApprovalDecision,
    ) -> Result<ApprovalReply, String> {
        let Some(p) = self.pending.remove(request_id) else {
            return Err("Nothing is waiting for that approval any more.".into());
        };
        let word = match decision {
            ApprovalDecision::Approve | ApprovalDecision::ApproveForTeam => "accept",
            ApprovalDecision::ApproveForThread => "acceptForSession",
            ApprovalDecision::Deny { .. } => "decline",
        };
        let steer = match decision {
            ApprovalDecision::Deny { message } => message
                .as_ref()
                .map(|m| m.trim().to_owned())
                .filter(|m| !m.is_empty()),
            _ => None,
        };
        let result = match &p.asked {
            Asked::Command | Asked::FileChange => json!({ "decision": word }),
            Asked::Permissions { requested } => match decision {
                ApprovalDecision::Deny { .. } => json!({ "permissions": {}, "scope": "turn" }),
                ApprovalDecision::Approve | ApprovalDecision::ApproveForTeam => {
                    json!({ "permissions": granted(requested), "scope": "turn" })
                }
                ApprovalDecision::ApproveForThread => {
                    json!({ "permissions": granted(requested), "scope": "session" })
                }
            },
            Asked::Question { .. } => {
                self.pending.insert(request_id.to_owned(), p);
                return Err("That request is a question, not something to approve.".into());
            }
        };
        Ok(ApprovalReply {
            rpc_id: p.rpc_id,
            result,
            steer,
        })
    }

    /// The answer to a question the person gave: `(program's request id, result)`.
    pub fn answer_reply(
        &mut self,
        request_id: &str,
        answers: &[Answer],
    ) -> Result<(Value, Value), String> {
        let Some(p) = self.pending.remove(request_id) else {
            return Err("Nothing is waiting for that answer any more.".into());
        };
        let Asked::Question { ids } = &p.asked else {
            self.pending.insert(request_id.to_owned(), p);
            return Err("That request is an approval, not a question.".into());
        };
        let mut map = serde_json::Map::new();
        for qid in ids {
            let values: Vec<String> = answers
                .iter()
                .filter(|a| &a.question_id == qid)
                .flat_map(|a| a.values.iter().cloned())
                .collect();
            map.insert(qid.clone(), json!({ "answers": values }));
        }
        Ok((p.rpc_id, json!({ "answers": Value::Object(map) })))
    }

    /// End the running turn with `outcome`: complete every open item, then `TurnCompleted`.
    /// Nothing when no turn is running.
    pub fn finish_turn(&mut self, outcome: TurnOutcome) -> Vec<AgentEvent> {
        let Some(turn) = self.turn.take() else {
            return Vec::new();
        };
        let status = match outcome {
            TurnOutcome::Completed => ItemStatus::Completed,
            TurnOutcome::Interrupted => ItemStatus::Cancelled,
            TurnOutcome::Failed { .. } => ItemStatus::Failed,
        };
        let mut out = self.complete_open(status);
        if let Some((id, entries)) = turn.todos {
            out.push(AgentEvent::ItemCompleted {
                item: AgentItem {
                    id,
                    parent_id: None,
                    status: if status == ItemStatus::Failed {
                        ItemStatus::Failed
                    } else {
                        ItemStatus::Completed
                    },
                    kind: ItemKind::Todos { entries },
                },
            });
        }
        self.pending.clear();
        out.push(AgentEvent::TurnCompleted { outcome });
        out
    }

    /// The program has ended without being asked to: the running turn fails with `message`,
    /// then `Closed`.
    pub fn process_died(&mut self, message: &str) -> Vec<AgentEvent> {
        let mut out = self.finish_turn(TurnOutcome::Failed {
            message: message.to_owned(),
        });
        out.extend(self.complete_open(ItemStatus::Failed));
        out.push(AgentEvent::Closed {
            error: Some(message.to_owned()),
        });
        out
    }

    /// The session is being closed: a running turn ends as interrupted, then `Closed`.
    pub fn close_events(&mut self) -> Vec<AgentEvent> {
        let mut out = self.finish_turn(TurnOutcome::Interrupted);
        out.extend(self.complete_open(ItemStatus::Cancelled));
        out.push(AgentEvent::Closed { error: None });
        out
    }

    // ----- items -----

    fn item_started(&mut self, thread: &str, item: &Value) -> Vec<Out> {
        let our = self.our_id(thread, items::id_of(item));
        if self.open.contains_key(&our) || self.done.contains(&our) {
            return Vec::new();
        }
        self.register_children(item, &our);
        let Some(kind) = items::started_kind(item, &self.cwd) else {
            self.done.insert(our);
            return Vec::new();
        };
        self.start(our, thread, kind)
    }

    fn item_completed(&mut self, thread: &str, item: &Value) -> Vec<Out> {
        let our = self.our_id(thread, items::id_of(item));
        if self.done.contains(&our) {
            return Vec::new();
        }
        self.register_children(item, &our);
        let Some(mut kind) = items::kind_of(item, &self.cwd) else {
            self.done.insert(our);
            return Vec::new();
        };
        let mut out = Vec::new();
        if !self.open.contains_key(&our) {
            let started = items::started_kind(item, &self.cwd).unwrap_or_else(|| kind.clone());
            out.extend(self.start(our.clone(), thread, started));
        }
        let Some(open) = self.open.remove(&our) else {
            return out;
        };
        self.order.retain(|i| i != &our);
        self.done.insert(our.clone());
        // What only streamed (the completed item came without it) is kept.
        match (&mut kind, &open.kind) {
            (ItemKind::Command { output, .. }, ItemKind::Command { output: seen, .. })
                if item.get("aggregatedOutput").is_none_or(Value::is_null) =>
            {
                *output = seen.clone();
            }
            (ItemKind::AssistantMessage { text }, ItemKind::AssistantMessage { text: seen })
            | (ItemKind::Reasoning { text }, ItemKind::Reasoning { text: seen })
            | (ItemKind::Plan { markdown: text }, ItemKind::Plan { markdown: seen })
                if text.is_empty() =>
            {
                *text = seen.clone();
            }
            (ItemKind::Tool { output, .. }, ItemKind::Tool { output: seen, .. })
                if output.is_none() =>
            {
                *output = seen.clone();
            }
            _ => {}
        }
        out.push(Out::Event(AgentEvent::ItemCompleted {
            item: AgentItem {
                id: our,
                parent_id: open.parent,
                status: items::completed_status(item),
                kind,
            },
        }));
        out
    }

    fn start(&mut self, our: String, thread: &str, kind: ItemKind) -> Vec<Out> {
        let parent = self.parent_of(thread);
        self.open.insert(
            our.clone(),
            Open {
                kind: kind.clone(),
                parent: parent.clone(),
                streamed: 0,
                cut: false,
                summary_seen: false,
            },
        );
        self.order.push(our.clone());
        vec![Out::Event(AgentEvent::ItemStarted {
            item: AgentItem {
                id: our,
                parent_id: parent,
                status: ItemStatus::InProgress,
                kind,
            },
        })]
    }

    fn text_delta(&mut self, thread: &str, params: &Value, implied: ItemKind) -> Vec<Out> {
        let text = params.get("delta").and_then(Value::as_str).unwrap_or("");
        if text.is_empty() {
            return Vec::new();
        }
        let codex_id = params.get("itemId").and_then(Value::as_str);
        let our = self.our_id(thread, codex_id);
        if self.done.contains(&our) {
            return Vec::new();
        }
        let mut out = Vec::new();
        if !self.open.contains_key(&our) {
            out.extend(self.start(our.clone(), thread, implied));
        }
        let Some(open) = self.open.get_mut(&our) else {
            return out;
        };
        let target = match &mut open.kind {
            ItemKind::AssistantMessage { text } | ItemKind::Reasoning { text } => text,
            ItemKind::Plan { markdown } => markdown,
            _ => return out,
        };
        if target.len() + text.len() <= TEXT_CAP {
            target.push_str(text);
        }
        out.push(Out::Event(AgentEvent::ItemDelta {
            item_id: our,
            field: DeltaField::Text,
            text: text.to_owned(),
        }));
        out
    }

    fn output_delta(&mut self, thread: &str, params: &Value, text: &str) -> Vec<Out> {
        if text.is_empty() {
            return Vec::new();
        }
        let codex_id = params.get("itemId").and_then(Value::as_str);
        let our = self.our_id(thread, codex_id);
        if self.done.contains(&our) {
            return Vec::new();
        }
        let mut out = Vec::new();
        if !self.open.contains_key(&our) {
            let implied = ItemKind::Command {
                command: String::new(),
                cwd: None,
                output: String::new(),
                exit_code: None,
                duration_ms: None,
            };
            out.extend(self.start(our.clone(), thread, implied));
        }
        let Some(open) = self.open.get_mut(&our) else {
            return out;
        };
        if open.cut {
            return out;
        }
        let room = OUTPUT_CAP.saturating_sub(open.streamed);
        let (piece, cut_now) = if text.len() <= room {
            (text.to_owned(), false)
        } else {
            let mut end = room;
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            (format!("{}{CUT_NOTE}", &text[..end]), true)
        };
        open.streamed = if cut_now {
            OUTPUT_CAP
        } else {
            open.streamed + piece.len()
        };
        open.cut = cut_now;
        match &mut open.kind {
            ItemKind::Command { output, .. } => output.push_str(&piece),
            ItemKind::Tool { output, .. } => {
                output.get_or_insert_with(String::new).push_str(&piece)
            }
            _ => return out,
        }
        out.push(Out::Event(AgentEvent::ItemDelta {
            item_id: our,
            field: DeltaField::Output,
            text: piece,
        }));
        out
    }

    fn patch_updated(&mut self, thread: &str, params: &Value) -> Vec<Out> {
        let Some(our) = self.existing_id(thread, params) else {
            return Vec::new();
        };
        let changes: Vec<_> = params
            .get("changes")
            .and_then(Value::as_array)
            .map(|cs| cs.iter().map(|c| diff::file_diff(c, &self.cwd)).collect())
            .unwrap_or_default();
        let Some(open) = self.open.get_mut(&our) else {
            return Vec::new();
        };
        if !matches!(open.kind, ItemKind::FileChange { .. }) {
            return Vec::new();
        }
        open.kind = ItemKind::FileChange { changes };
        vec![Out::Event(AgentEvent::ItemUpdated {
            item: AgentItem {
                id: our,
                parent_id: open.parent.clone(),
                status: ItemStatus::InProgress,
                kind: open.kind.clone(),
            },
        })]
    }

    fn plan_updated(&mut self, params: &Value) -> Vec<Out> {
        let turn_no = self.turn_no;
        let Some(turn) = self.turn.as_mut() else {
            return Vec::new();
        };
        let entries: Vec<TodoEntry> = params
            .get("plan")
            .and_then(Value::as_array)
            .map(|steps| {
                steps
                    .iter()
                    .map(|s| TodoEntry {
                        text: s
                            .get("step")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                        status: match s.get("status").and_then(Value::as_str) {
                            Some("inProgress") | Some("in_progress") => TodoStatus::InProgress,
                            Some("completed") => TodoStatus::Done,
                            _ => TodoStatus::Pending,
                        },
                    })
                    .collect()
            })
            .unwrap_or_default();
        let (event, id) = match &turn.todos {
            None => {
                let id = format!("{turn_no}:todos");
                (true, id)
            }
            Some((id, _)) => (false, id.clone()),
        };
        turn.todos = Some((id.clone(), entries.clone()));
        let item = AgentItem {
            id,
            parent_id: None,
            status: ItemStatus::InProgress,
            kind: ItemKind::Todos { entries },
        };
        vec![Out::Event(if event {
            AgentEvent::ItemStarted { item }
        } else {
            AgentEvent::ItemUpdated { item }
        })]
    }

    fn token_usage(&mut self, params: &Value) -> Vec<Out> {
        let Some(usage) = TokenUsage::parse(params) else {
            return Vec::new();
        };
        let previous = self.latest_total.replace(usage.total);
        let Some(turn) = self.turn.as_mut() else {
            return Vec::new();
        };
        let base = *turn
            .base
            .get_or_insert(previous.unwrap_or_else(|| usage.total.minus(usage.last)));
        vec![Out::Event(AgentEvent::Usage(usage.for_turn(base)))]
    }

    // ----- helpers -----

    fn outcome_of(&self, turn: &Value) -> TurnOutcome {
        match turn.get("status").and_then(Value::as_str) {
            Some("interrupted") => TurnOutcome::Interrupted,
            Some("failed") => TurnOutcome::Failed {
                message: error_message(turn.get("error"))
                    .or_else(|| self.turn.as_ref().and_then(|t| t.last_error.clone()))
                    .map(|m| sentence(&m))
                    .unwrap_or_else(|| "Codex could not finish this turn.".into()),
            },
            _ => TurnOutcome::Completed,
        }
    }

    fn complete_open(&mut self, status: ItemStatus) -> Vec<AgentEvent> {
        let order = std::mem::take(&mut self.order);
        let mut out = Vec::new();
        for id in order {
            if let Some(open) = self.open.remove(&id) {
                self.done.insert(id.clone());
                out.push(AgentEvent::ItemCompleted {
                    item: AgentItem {
                        id,
                        parent_id: open.parent,
                        status,
                        kind: open.kind,
                    },
                });
            }
        }
        self.open.clear();
        out
    }

    fn ask(
        &mut self,
        rpc_id: Value,
        asked: Asked,
        parent: Option<String>,
        request: ApprovalRequest,
    ) -> Vec<Out> {
        self.request_seq += 1;
        let request_id = format!("codex-approval-{}", self.request_seq);
        self.pending
            .insert(request_id.clone(), PendingRequest { rpc_id, asked });
        vec![Out::Event(AgentEvent::ApprovalRequested {
            request_id,
            parent_id: parent,
            request,
        })]
    }

    fn notice(&mut self, text: String) -> Vec<Out> {
        if self.turn.is_none() {
            if self.notices.len() >= MAX_QUEUED_NOTICES {
                self.notices.pop_front();
            }
            self.notices.push_back(text);
            return Vec::new();
        }
        self.notice_seq += 1;
        let id = format!("{}:notice-{}", self.turn_no, self.notice_seq);
        let item = AgentItem {
            id,
            parent_id: None,
            status: ItemStatus::InProgress,
            kind: ItemKind::Notice { text },
        };
        let mut done = item.clone();
        done.status = ItemStatus::Completed;
        vec![
            Out::Event(AgentEvent::ItemStarted { item }),
            Out::Event(AgentEvent::ItemCompleted { item: done }),
        ]
    }

    fn flush_notices(&mut self) -> Vec<Out> {
        if self.turn.is_none() {
            return Vec::new();
        }
        let queued: Vec<String> = self.notices.drain(..).collect();
        queued.into_iter().flat_map(|t| self.notice(t)).collect()
    }

    fn is_main(&self, thread: &str) -> bool {
        thread.is_empty() || self.thread.as_deref().is_none_or(|t| t == thread)
    }

    fn parent_of(&self, thread: &str) -> Option<String> {
        if self.is_main(thread) {
            None
        } else {
            self.children.get(thread).cloned()
        }
    }

    fn register_children(&mut self, item: &Value, our: &str) {
        for child in items::spawned_threads(item) {
            if self.children.len() >= MAX_CHILD_THREADS && !self.children.contains_key(&child) {
                continue;
            }
            self.children.insert(child, our.to_owned());
        }
    }

    /// Our id for a Codex item of `thread`, made the first time it is asked for.
    fn our_id(&mut self, thread: &str, codex_id: Option<&str>) -> String {
        let codex_id = match codex_id {
            Some(c) => c.to_owned(),
            None => {
                self.anon_seq += 1;
                format!("anon-{}", self.anon_seq)
            }
        };
        let key = (thread.to_owned(), codex_id.clone());
        if let Some(id) = self.ids.get(&key) {
            return id.clone();
        }
        let id = if self.is_main(thread) {
            format!("{}:{codex_id}", self.turn_no)
        } else {
            format!("{}:{thread}:{codex_id}", self.turn_no)
        };
        self.ids.insert(key, id.clone());
        id
    }

    fn existing_id(&self, thread: &str, params: &Value) -> Option<String> {
        let codex_id = params.get("itemId").and_then(Value::as_str)?;
        self.ids
            .get(&(thread.to_owned(), codex_id.to_owned()))
            .cloned()
    }

    fn warn_once(&mut self, what: &str) {
        if self.warned.len() < 256 && self.warned.insert(what.to_owned()) {
            tracing::warn!("codex: skipped {what}, which this adapter does not know");
        }
    }
}

/// The thread id and model from a `thread/start` or `thread/resume` answer.
pub fn thread_started(result: &Value) -> Option<(String, Option<String>)> {
    let id = result.pointer("/thread/id").and_then(Value::as_str)?;
    let model = result
        .get("model")
        .and_then(Value::as_str)
        .or_else(|| result.pointer("/thread/model").and_then(Value::as_str))
        .filter(|m| !m.is_empty())
        .map(str::to_owned);
    Some((id.to_owned(), model))
}

/// Only the events of a list of [`Out`]s.
fn events(list: Vec<AgentEvent>) -> Vec<Out> {
    list.into_iter().map(Out::Event).collect()
}

/// A `TurnError`'s message, with its details when there are any.
fn error_message(error: Option<&Value>) -> Option<String> {
    let e = error?;
    let message = e.get("message").and_then(Value::as_str)?.trim();
    if message.is_empty() {
        return None;
    }
    match e
        .get("additionalDetails")
        .and_then(Value::as_str)
        .filter(|d| !d.trim().is_empty())
    {
        Some(d) => Some(format!("{} {}", sentence(message), d.trim())),
        None => Some(message.to_owned()),
    }
}

/// `text` ending with a full stop.
fn sentence(text: &str) -> String {
    let t = text.trim();
    if t.ends_with(['.', '!', '?']) {
        t.to_owned()
    } else {
        format!("{t}.")
    }
}

fn command_reason(params: &Value) -> Option<String> {
    if params.get("kind").and_then(Value::as_str) == Some("writeStdin") {
        return Some("Codex wants to type into a command that is running.".into());
    }
    let ctx = params.get("networkApprovalContext")?;
    let host = ctx.get("host").and_then(Value::as_str)?;
    Some(format!("Codex wants network access to {host}."))
}

fn question(q: &Value) -> Question {
    let get = |k: &str| q.get(k).and_then(Value::as_str).unwrap_or("").to_owned();
    let header = get("header");
    Question {
        id: get("id"),
        text: get("question"),
        header: (!header.is_empty()).then_some(header),
        options: q
            .get("options")
            .and_then(Value::as_array)
            .map(|os| {
                os.iter()
                    .map(|o| QuestionOption {
                        label: o
                            .get("label")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                        description: o
                            .get("description")
                            .and_then(Value::as_str)
                            .filter(|d| !d.is_empty())
                            .map(str::to_owned),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        multi_select: false,
    }
}

/// The permissions to grant for "yes": what was asked, in the granted profile's shape
/// (`network`, `fileSystem`).
fn granted(requested: &Value) -> Value {
    let mut out = serde_json::Map::new();
    for key in ["network", "fileSystem"] {
        if let Some(v) = requested.get(key).filter(|v| !v.is_null()) {
            out.insert(key.into(), v.clone());
        }
    }
    Value::Object(out)
}

#[cfg(test)]
mod tests;
