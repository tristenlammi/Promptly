//! What a thread is made of.
//!
//! A **thread** is one conversation with one agent in one workspace. A **turn** is one message
//! from the person and everything the agent did in answer. An **item** is one thing on the
//! timeline: a message, a command, a file change, a question.
//!
//! Every provider's own stream is translated into these by its adapter, so the engine, the
//! store and the UI know one vocabulary. An adapter that meets something it has no kind for
//! uses [`ItemKind::Tool`], never drops it.
//!
//! An item is sent whole when it starts and whole when it ends (`thread.item`). In between,
//! text that streams arrives as `thread.item_delta` and is appended to one field.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::common::{FileDiff, Usage};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Item {
    pub id: String,
    pub thread_id: String,
    pub turn_id: String,
    /// Order within the thread. Never reused, never changed.
    pub seq: u32,
    pub status: ItemStatus,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number | null")]
    pub completed_at: Option<i64>,
    /// Set when the item is the work of a sub-agent: the id of its [`ItemKind::SubAgent`] item.
    pub parent_id: Option<String>,
    pub kind: ItemKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ItemStatus {
    InProgress,
    Completed,
    Failed,
    /// The person said no to it, or the turn was stopped before it finished.
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum ItemKind {
    /// What the person sent.
    UserMessage { parts: Vec<InputPart> },
    /// The agent's words. Streams into `text`.
    AssistantMessage { text: String },
    /// The agent's thinking, when the provider shows it. Streams into `text`.
    Reasoning { text: String },
    /// A shell command. Streams into `output`.
    Command {
        command: String,
        cwd: Option<String>,
        output: String,
        exit_code: Option<i32>,
        #[ts(type = "number | null")]
        duration_ms: Option<u64>,
    },
    /// Files written, edited or removed in one step.
    FileChange { changes: Vec<FileDiff> },
    /// Files read.
    FileRead { paths: Vec<String> },
    /// A search of the workspace (by content or by name).
    Search {
        query: String,
        path: Option<String>,
        summary: Option<String>,
    },
    /// A web search or a page fetched.
    Web {
        query: Option<String>,
        url: Option<String>,
        summary: Option<String>,
    },
    /// Any other tool, MCP tools included. `output` streams.
    Tool {
        name: String,
        /// The MCP server it belongs to, if any.
        server: Option<String>,
        /// One line saying what it is doing, if the provider gives one.
        title: Option<String>,
        input: Value,
        output: Option<String>,
    },
    /// The agent's own to-do list. Sent again whole whenever it changes.
    Todos { entries: Vec<TodoEntry> },
    /// A plan written in plan mode, waiting for the person's yes.
    Plan { markdown: String },
    /// A coordinating agent's plan for its team, shown to the person before any of it
    /// starts: they may change it, start it, ask for another, or drop it.
    TeamPlan {
        steps: Vec<PlanStep>,
        /// What the agent said about the plan as a whole.
        #[serde(default)]
        note: Option<String>,
        state: PlanState,
        /// How it stands against the person's limit for one plan. `None` while there is none.
        #[serde(default)]
        limit: Option<PlanLimit>,
    },
    /// Several versions of one piece of work, each made by a helper in a copy of its own
    /// and pictured, for the person to choose between.
    Variants {
        /// What all of them were asked to make.
        brief: String,
        options: Vec<VariantOption>,
        state: VariantsState,
    },
    /// A job is done: what came of each part, for the person to try and to publish.
    JobDone {
        /// The timeline item of the plan it finishes. `None` for a job that had no plan.
        #[serde(default)]
        plan: Option<String>,
        /// What was done as a whole, in the agent's words. `None`: the app made this itself.
        #[serde(default)]
        summary: Option<String>,
        steps: Vec<DoneStep>,
        /// What nobody has tried yet.
        #[serde(default)]
        not_tried: Vec<String>,
    },
    /// A helper agent the agent started. Its own items carry this item's id as `parent_id`.
    SubAgent {
        name: Option<String>,
        prompt: String,
        summary: Option<String>,
        /// The model it ran on, when the agent says: as asked for at first ("haiku"), then
        /// the one that really answered.
        #[serde(default)]
        model: Option<String>,
    },
    /// The agent wants to do something and needs a yes first.
    Approval {
        request_id: String,
        request: ApprovalRequest,
        decision: Option<ApprovalDecision>,
    },
    /// The agent asked the person something. One whose `request_id` starts with
    /// [`ASKED`] stops nobody: it stays open after the turn it was asked in.
    Question {
        request_id: String,
        questions: Vec<Question>,
        answers: Option<Vec<Answer>>,
    },
    /// Something went wrong, in words.
    Error { message: String },
    /// A note from the engine or the provider that is not the agent talking: the context was
    /// compacted, the model changed, files were rewound.
    Notice { text: String },
    /// News of the thread's goal (a condition the agent keeps working towards, round after
    /// round, until a check finds it met): it was set, a check found it not met yet, it was
    /// met, the agent stopped checking, or it was cleared.
    Goal {
        condition: String,
        state: GoalState,
        /// How many checks there have been, this one included.
        #[serde(default)]
        round: Option<u32>,
        /// Why the check came out as it did, in the checker's words.
        #[serde(default)]
        detail: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum GoalState {
    /// Just set; no check yet.
    Set,
    /// The last check found it not met; the agent is working on.
    NotYet,
    /// A check found it met. The goal is over.
    Met,
    /// The agent stopped checking without the goal being met; the goal is still set and the
    /// next message takes it up again.
    Paused,
    /// The person cleared it.
    Cleared,
}

impl GoalState {
    /// Whether a goal in this state is still being worked towards.
    pub fn is_open(self) -> bool {
        matches!(self, GoalState::Set | GoalState::NotYet | GoalState::Paused)
    }
}

/// One piece of what the person sent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum InputPart {
    Text {
        text: String,
    },
    /// A picture. `path` is an absolute path on this computer (the UI saves a pasted picture
    /// to the engine's attachments folder first: `turns.attach`).
    Image {
        path: String,
        mime: String,
    },
    /// A file or folder of the workspace the person pointed at, by relative path.
    Mention {
        path: String,
    },
    /// A document the person attached (a spec, a log, a PDF). `path` is an absolute path on
    /// this computer, in the thread's attachments (`turns.attach` saved it); `name` is what
    /// the file was called where it came from.
    File {
        path: String,
        name: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TodoEntry {
    pub text: String,
    pub status: TodoStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum TodoStatus {
    Pending,
    InProgress,
    Done,
}

/// What the agent is asking leave to do.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum ApprovalRequest {
    Command {
        command: String,
        cwd: Option<String>,
        reason: Option<String>,
    },
    FileChange {
        changes: Vec<FileDiff>,
        reason: Option<String>,
    },
    /// Leaving plan mode: the plan is in `markdown`.
    Plan { markdown: String },
    Tool {
        name: String,
        server: Option<String>,
        input: Value,
        reason: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum ApprovalDecision {
    Approve,
    /// Yes, and do not ask again for things like this in this thread.
    ApproveForThread,
    /// Yes, and do not ask again for things like this from anyone on this thread's team:
    /// the thread's agent and every helper working for it. The app keeps this itself
    /// (`team.grants`); some things are never allowed in advance and still ask.
    ApproveForTeam,
    /// No. `message` tells the agent what to do instead.
    Deny {
        message: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Question {
    pub id: String,
    pub text: String,
    /// A few words shown above it.
    pub header: Option<String>,
    /// Empty when the person is to type an answer.
    pub options: Vec<QuestionOption>,
    pub multi_select: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct QuestionOption {
    pub label: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Answer {
    pub question_id: String,
    /// The labels chosen, or one typed answer.
    pub values: Vec<String>,
}

/// Which field a delta is appended to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum DeltaField {
    /// `text` of a message or of reasoning, `markdown` of a plan.
    Text,
    /// `output` of a command or a tool.
    Output,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Turn {
    pub id: String,
    pub thread_id: String,
    pub status: TurnStatus,
    #[ts(type = "number")]
    pub started_at: i64,
    #[ts(type = "number | null")]
    pub completed_at: Option<i64>,
    /// The saved points of the workspace from just before and just after this turn. Rewinding
    /// to this turn restores `checkpoint_before`; the turn's changes are the diff of the two.
    pub checkpoint_before: Option<String>,
    pub checkpoint_after: Option<String>,
    pub usage: Option<Usage>,
    /// Why it failed, in words.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum TurnStatus {
    Running,
    Completed,
    Interrupted,
    Failed,
}

/// One piece of work in a [`ItemKind::TeamPlan`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct PlanStep {
    pub title: String,
    /// The helper it goes to, by its name in the team.
    pub helper: String,
    /// How hard that helper is to think. `None`: as the helper is set.
    #[serde(default)]
    pub effort: Option<crate::common::Effort>,
    /// The steps (counted from 1) that must be done before this one can start.
    #[serde(default)]
    pub after: Vec<u32>,
    /// More about the step than its title, in the agent's words.
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "state", rename_all = "snake_case")]
#[ts(export)]
pub enum PlanState {
    /// Waiting for the person.
    Proposed,
    /// The person said to start it, as its steps now read.
    Started,
    /// The person asked for another plan.
    ChangesAsked { text: String },
    /// The person does not want it.
    Dropped,
}

/// How much of the subscriptions' weeks has gone since a plan started, and how much may.
/// The agents' meters are all there is to go by: they count everything the person does with
/// that subscription, in this app or not.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PlanLimit {
    /// How much it may use (percentage points of a week). Grows each time the person lets
    /// it go on.
    pub percent: u32,
    /// The person's limit it was reckoned from.
    pub each: u32,
    /// The most any one meter rose by.
    pub used: f64,
    /// It is used up: nothing more is handed out until the person says so.
    pub paused: bool,
    pub meters: Vec<PlanMeter>,
}

/// One subscription's week, watched for a plan.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct PlanMeter {
    pub provider_id: String,
    pub label: String,
    /// What it stood at when it was last looked at (percent).
    pub at: f64,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub resets_at: Option<i64>,
    /// How far it has risen since the plan started (percentage points).
    pub rose: f64,
}

pub const MAX_PLAN_STEPS: usize = 40;

/// How the `request_id` of a question begins that the app itself keeps open for the person,
/// whatever its agent does meanwhile.
pub const ASKED: &str = "ask:";

/// One part of a [`ItemKind::JobDone`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct DoneStep {
    pub title: String,
    pub helper: String,
    /// The helper's chat that did it.
    #[serde(default)]
    pub run: Option<String>,
    /// Its work is in the project. False: it was left out, or is still in its own copy.
    pub done: bool,
}

/// One version in a [`ItemKind::Variants`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct VariantOption {
    /// The helper's chat that makes it.
    pub run: String,
    pub helper: String,
    /// The direction this one was told to take, when the agent gave each its own.
    #[serde(default)]
    pub direction: Option<String>,
    pub state: VariantState,
    /// What its helper said of it when it was done, or why there is none.
    #[serde(default)]
    pub note: Option<String>,
    /// Real pictures of it, taken by its helper.
    #[serde(default)]
    pub pictures: Vec<VariantPicture>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum VariantState {
    Working,
    Ready,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct VariantPicture {
    /// What to ask `team.variant_picture` for.
    pub id: String,
    /// "phone", "desktop", ...
    pub size: String,
    /// "light" or "dark".
    pub theme: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "state", rename_all = "snake_case")]
#[ts(export)]
pub enum VariantsState {
    /// Being made, or waiting for the person to choose.
    Open,
    /// The person chose this one.
    Picked { run: String },
    /// The person wants parts of several put together.
    MixAsked { text: String },
    /// The person wants none of them.
    Dropped,
}

pub const MAX_VARIANTS: usize = 4;
