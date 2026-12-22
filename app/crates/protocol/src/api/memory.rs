//! Memory: the instruction files agents read at the start of every conversation
//! (`CLAUDE.md`, `AGENTS.md` and the like), in a project and for every project.
//!
//! Each agent names the files it reads; the app lists them, shows which agents read which,
//! and lets the person read and change them. Only the files an agent names can be opened
//! through here: a path is checked against that list, never taken on trust.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::methods;

/// The largest instruction file read or written through here.
pub const MAX_MEMORY_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MemoryScope {
    /// In the project's folder, shared with everyone who works on it.
    Project,
    /// In the project's folder, for this person only (not meant to be committed).
    ProjectPrivate,
    /// For every project of this person.
    User,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct MemoryFile {
    /// Absolute.
    pub path: String,
    pub scope: MemoryScope,
    /// The names of the agents that read it.
    pub readers: Vec<String>,
    pub exists: bool,
    #[ts(type = "number")]
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct MemoryListParams {
    /// The project whose files to list with the person's own. None: only the person's own.
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MemoryListResult {
    pub files: Vec<MemoryFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct MemoryReadParams {
    pub project_id: Option<String>,
    /// A path from `memory.list`.
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MemoryReadResult {
    /// Empty when the file is not there yet.
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct MemoryWriteParams {
    pub project_id: Option<String>,
    pub path: String,
    /// The whole file. Empty removes the file.
    pub text: String,
}

methods! {
    MemoryList = "memory.list": MemoryListParams => MemoryListResult;
    MemoryRead = "memory.read": MemoryReadParams => MemoryReadResult;
    /// Agents read the file when a conversation starts: an open thread sees a change when
    /// its agent next starts.
    MemoryWrite = "memory.write": MemoryWriteParams => MemoryFile;
}
