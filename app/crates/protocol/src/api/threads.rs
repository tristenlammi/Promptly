//! Threads: one conversation with one agent in one workspace.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::providers::SlashCommand;
use crate::common::{Access, Effort, Empty, Mode, Usage};
use crate::timeline::{DeltaField, InputPart, Item, Turn};
use crate::{events, methods};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Thread {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub status: ThreadStatus,
    pub provider_id: String,
    pub model: Option<String>,
    pub effort: Option<Effort>,
    pub mode: Mode,
    pub access: Access,
    pub workspace: ThreadWorkspace,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number")]
    pub updated_at: i64,
    pub archived: bool,
    /// Something happened here that the person has not looked at yet.
    pub unread: bool,
    /// The latest usage the provider reported (for the context meter).
    pub usage: Option<Usage>,
    /// The first words of the last thing said, for the list.
    pub preview: Option<String>,
    /// For a side chat: the thread it branched off. A side chat knows what was said there
    /// up to its first message, works in the same folder, and is not in the thread list.
    #[serde(default)]
    pub side_of: Option<String>,
    /// The goal the agent is working towards, while there is one.
    #[serde(default)]
    pub goal: Option<ThreadGoal>,
    /// For a helper's run: whose it is and what it was asked. It works in that thread's
    /// folder and is not in the thread list.
    #[serde(default)]
    pub helper: Option<crate::api::team::ThreadHelper>,
    /// Something in it waits for the person although no turn may be running: unlike
    /// [`ThreadStatus::NeedsYou`] it stops nobody, and it stays until they have answered.
    #[serde(default)]
    pub waits_for: Option<WaitsFor>,
}

/// What a thread has open for the person.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum WaitsFor {
    /// A question its agent asked.
    Question,
    /// A plan to start or change.
    Plan,
    /// A plan that has used what the person allows one plan.
    PlanLimit,
    /// Versions to choose from.
    Versions,
}

/// A thread's goal as it stands: what the last piece of news about it said.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ThreadGoal {
    pub condition: String,
    pub state: crate::timeline::GoalState,
    /// How many checks have found it not met.
    pub rounds: u32,
    /// What the last check said.
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ThreadStatus {
    Idle,
    Running,
    /// Waiting for the person: an approval or a question is open.
    NeedsYou,
    /// The last turn failed.
    Failed,
}

/// Where a thread's agent works.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadWorkspace {
    pub kind: WorkspaceKind,
    /// The directory, absolute. The project's folder, or the worktree's.
    pub path: String,
    /// The branch checked out there, if it is a git repository.
    pub branch: Option<String>,
    /// For a worktree: the branch it was made from.
    pub base_branch: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum WorkspaceKind {
    /// The project's own folder, shared with every other local thread.
    Local,
    /// A git worktree of the project that this thread has to itself.
    Worktree,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadsListParams {
    /// `None` for every project.
    pub project_id: Option<String>,
    #[serde(default)]
    pub include_archived: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadsListResult {
    pub threads: Vec<Thread>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadsCreateParams {
    pub project_id: String,
    /// Each of these falls back to the project's default, then the settings'.
    pub provider_id: Option<String>,
    pub model: Option<String>,
    pub effort: Option<Effort>,
    pub mode: Option<Mode>,
    pub access: Option<Access>,
    pub workspace: Option<NewWorkspace>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum NewWorkspace {
    Local,
    /// A new worktree on a new branch. `branch` is made up from the title when left out.
    Worktree {
        base_branch: Option<String>,
        branch: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadRef {
    pub thread_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadsGetResult {
    pub thread: Thread,
    pub turns: Vec<Turn>,
    /// Every item, in `seq` order.
    pub items: Vec<Item>,
    /// Messages sent while a turn was running, waiting to start, oldest first. They have no
    /// turn or item yet. Changes arrive as `thread.queued`.
    #[serde(default)]
    pub queued: Option<Vec<QueuedMessage>>,
}

/// What can be typed after `/` in a thread: the agent's commands and skills as they are in
/// that thread's folder (a project has skills of its own).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadsCommandsResult {
    pub commands: Vec<SlashCommand>,
}

/// A message waiting to start.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct QueuedMessage {
    /// The id its turn will have.
    pub turn_id: String,
    pub thread_id: String,
    pub input: Vec<InputPart>,
    #[ts(type = "number")]
    pub created_at: i64,
    /// It was waiting when the app last stopped. A held message does not start on its own:
    /// the person sends it (`turns.send_queued`) or takes it back (`turns.cancel_queued`).
    pub held: bool,
}

/// A thread's waiting messages changed: the whole list.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadQueuedEvent {
    pub thread_id: String,
    pub queued: Vec<QueuedMessage>,
}

/// The thread's turns and items changed in a way the events did not spell out (the
/// conversation was taken back to an earlier point): ask `threads.get` again.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadResetEvent {
    pub thread_id: String,
}

/// A thread setting that `threads.update` can clear (`clear`), so it falls back to the
/// provider's own default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ThreadField {
    Model,
    Effort,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadsUpdateParams {
    pub thread_id: String,
    pub title: Option<String>,
    /// These take effect from the next turn.
    pub model: Option<String>,
    pub effort: Option<Effort>,
    pub mode: Option<Mode>,
    pub access: Option<Access>,
    pub archived: Option<bool>,
    pub unread: Option<bool>,
    /// Settings to clear, applied after the fields above (`model` and `clear: ["model"]`
    /// together clear it).
    #[serde(default)]
    pub clear: Option<Vec<ThreadField>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadsDeleteParams {
    pub thread_id: String,
    /// Also remove the thread's worktree and its branch. Refused when the worktree has work
    /// that is in no commit, unless `force`.
    #[serde(default)]
    pub remove_worktree: bool,
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadDeleted {
    pub thread_id: String,
}

/// An item started, changed or finished: sent whole.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadItemEvent {
    pub thread_id: String,
    pub item: Item,
}

/// Text to append to one field of an item that is in progress.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadItemDeltaEvent {
    pub thread_id: String,
    pub item_id: String,
    pub field: DeltaField,
    pub text: String,
}

/// A turn started, or ended: sent whole.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadTurnEvent {
    pub thread_id: String,
    pub turn: Turn,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ThreadsForkParams {
    pub thread_id: String,
    /// Fork from the end of this turn. None: from the end of the thread's last finished turn.
    pub turn_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ThreadsRewindParams {
    pub thread_id: String,
    /// This turn and every later one are removed.
    pub before_turn_id: String,
}

methods! {
    ThreadsList = "threads.list": ThreadsListParams => ThreadsListResult;
    /// Makes the thread (and its worktree, if asked). Starts no turn.
    ThreadsCreate = "threads.create": ThreadsCreateParams => Thread;
    ThreadsGet = "threads.get": ThreadRef => ThreadsGetResult;
    ThreadsUpdate = "threads.update": ThreadsUpdateParams => Thread;
    ThreadsDelete = "threads.delete": ThreadsDeleteParams => Empty;
    /// The agent's commands and skills for this thread's folder. Empty when the agent has none.
    ThreadsCommands = "threads.commands": ThreadRef => ThreadsCommandsResult;
    /// Starts a side chat of this thread: a thread of its own that knows the conversation so
    /// far and adds nothing to it. An earlier side chat of the thread is deleted. Starts no turn.
    ThreadsSide = "threads.side": ThreadRef => Thread;
    /// Makes a thread of its own that starts as a copy of this one up to a turn: the same
    /// history, the same folder, and an agent that remembers the conversation up to there.
    /// This thread is left exactly as it was. Starts no turn.
    ThreadsFork = "threads.fork": ThreadsForkParams => Thread;
    /// Takes the conversation back to before a turn, leaving the files as they are: that
    /// turn and every later one are removed, and the agent no longer remembers them. (To
    /// put the files back too, use `checkpoints.restore` with `rewind_conversation`.)
    ThreadsRewind = "threads.rewind": ThreadsRewindParams => Empty;
}

events! {
    /// A thread was made or anything about it changed (title, status, usage, unread).
    ThreadUpdated = "thread.updated": Thread;
    ThreadRemoved = "thread.deleted": ThreadDeleted;
    ThreadTurn = "thread.turn": ThreadTurnEvent;
    ThreadItem = "thread.item": ThreadItemEvent;
    ThreadItemDelta = "thread.item_delta": ThreadItemDeltaEvent;
    ThreadQueued = "thread.queued": ThreadQueuedEvent;
    ThreadReset = "thread.reset": ThreadResetEvent;
}
