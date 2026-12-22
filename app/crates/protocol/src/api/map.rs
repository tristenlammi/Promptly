//! The project's map: what the app knows of where things are in a project's code, which
//! every agent of the project's team reads instead of reading the code afresh.
//!
//! Its lists of files and of what each defines are read from the code itself. Its notes are
//! written by an agent, one for each folder, and a note is shown only while every file it
//! describes is unchanged. Beside it is the log of what was decided.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::Empty;
use crate::methods;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MapRef {
    pub project_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MapStatusResult {
    pub files: u32,
    pub lines: u32,
    /// Folders that hold files.
    pub areas: u32,
    /// How many of them have a note that is shown now.
    pub noted: u32,
    /// Some of the folders with no note that is shown, the largest first.
    pub unnoted: Vec<String>,
    /// What was decided, the newest first.
    pub decisions: Vec<MapDecision>,
    /// The project has an agent chosen to write notes.
    pub has_agent: bool,
    /// That agent is writing notes now.
    pub writing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MapDecision {
    #[ts(type = "number")]
    pub at: i64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MapRefreshResult {
    /// False when there was nothing to write, or the agent is at it already.
    pub started: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MapForgetParams {
    pub project_id: String,
    /// The decision, by when it was written down.
    #[ts(type = "number")]
    pub at: i64,
}

methods! {
    MapStatus = "map.status": MapRef => MapStatusResult;
    /// Set the project's memory agent to write the notes that are missing or out of date.
    MapRefresh = "map.refresh": MapRef => MapRefreshResult;
    /// Take a decision out of the log.
    MapForgetDecision = "map.forget_decision": MapForgetParams => Empty;
}
