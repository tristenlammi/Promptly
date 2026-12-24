//! Saved points: the workspace as it was before and after each turn, and going back to one.
//!
//! Saved points live in the engine's own store, never in the project's `.git`, so they work
//! in a folder that is not a repository and never show in the person's history.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::FileDiff;
use crate::methods;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Checkpoint {
    pub id: String,
    pub thread_id: String,
    /// The turn it was taken for, if any.
    pub turn_id: Option<String>,
    pub label: String,
    #[ts(type = "number")]
    pub created_at: i64,
    /// Files this saved point does not hold, so going back to it leaves them as they are:
    /// larger than 50 MB, relative with forward slashes. `None` or empty when none were.
    #[serde(default)]
    pub too_large: Option<Vec<String>>,
    /// Files and folders it does not hold because they could not be read (no permission,
    /// open in another program); a folder ends in `/`. `None` or empty when none were.
    #[serde(default)]
    pub unreadable: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct CheckpointsListParams {
    pub thread_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct CheckpointsListResult {
    pub checkpoints: Vec<Checkpoint>,
}

/// One side of a comparison.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum CheckpointRef {
    Checkpoint {
        id: String,
    },
    /// The workspace as it is now.
    Working,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct CheckpointsDiffParams {
    pub thread_id: String,
    pub from: CheckpointRef,
    pub to: CheckpointRef,
    /// Only this file. `None` for all of them.
    pub path: Option<String>,
    /// Leave the patches out and send only the list with its counts.
    #[serde(default)]
    pub summary_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct DiffResult {
    pub files: Vec<FileDiff>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct CheckpointsRestoreParams {
    pub thread_id: String,
    pub checkpoint_id: String,
    /// Only these files. `None` for the whole workspace.
    pub paths: Option<Vec<String>>,
    /// Also take the conversation back to that point: later turns are removed from the
    /// thread and the agent no longer remembers them (where the provider can do that).
    #[serde(default)]
    pub rewind_conversation: bool,
    /// With `rewind_conversation`: take the conversation back to just before this turn (it
    /// and every later turn are removed). The unambiguous way to say it; without it the
    /// engine works it out from `checkpoint_id` (the point after a turn keeps that turn, the
    /// point before it removes it; a turn that changed nothing is read as "before").
    #[serde(default)]
    pub before_turn_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct CheckpointsRestoreResult {
    /// How many files were put back.
    pub restored: u32,
    /// Files that could not be written (open in another program), by relative path.
    pub not_restored: Vec<String>,
    /// A saved point of the workspace taken just before the restore, so it can be undone.
    pub undo_checkpoint_id: String,
    /// Set when the files were put back but the conversation could not be taken back: why,
    /// in a sentence. The files stay restored; `undo_checkpoint_id` undoes that.
    #[serde(default)]
    pub rewind_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct CommitsSinceParams {
    pub thread_id: String,
    pub turn_id: String,
}

/// What was committed (or merged) in a thread's folder since a turn started. Putting the
/// files back to before that turn does not take these back.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct CommitsSinceResult {
    pub commits: u32,
    /// The newest one's title.
    pub latest: Option<String>,
}

methods! {
    CheckpointsList = "checkpoints.list": CheckpointsListParams => CheckpointsListResult;
    CheckpointsDiff = "checkpoints.diff": CheckpointsDiffParams => DiffResult;
    CheckpointsRestore = "checkpoints.restore": CheckpointsRestoreParams => CheckpointsRestoreResult;
    CheckpointsCommitsSince = "checkpoints.commits_since": CommitsSinceParams => CommitsSinceResult;
}
