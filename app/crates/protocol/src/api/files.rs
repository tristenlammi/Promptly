//! Files of a workspace, for the person: the tree, reading, finding, opening elsewhere.
//!
//! Every path is relative to the workspace, with forward slashes. A path that leaves the
//! workspace (`..`, an absolute path, a link that points outside) is refused.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{Empty, WorkspaceRef};
use crate::{events, methods};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    #[ts(type = "number | null")]
    pub size: Option<u64>,
    /// Matched by the project's ignore rules (`node_modules`, build output).
    pub ignored: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FilesListParams {
    pub workspace: WorkspaceRef,
    /// The folder to list. `""` for the top.
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FilesListResult {
    /// One level, folders first, then by name. `.git` is never listed.
    pub entries: Vec<FileEntry>,
    /// The folder has more than the 5,000 entries the engine lists; the rest are left out.
    #[serde(default)]
    pub truncated: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FilePathParams {
    pub workspace: WorkspaceRef,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FilesReadResult {
    pub path: String,
    /// The text, when it is text and not too large.
    pub text: Option<String>,
    /// For a picture: its bytes, so it can be shown.
    pub data_base64: Option<String>,
    pub mime: Option<String>,
    #[ts(type = "number")]
    pub size: u64,
    pub binary: bool,
    /// The file is larger than the engine sends (2 MB) and `text` holds only its start.
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FilesWriteParams {
    pub workspace: WorkspaceRef,
    pub path: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FilesSearchParams {
    pub workspace: WorkspaceRef,
    /// Loose match on the path ("thrpan" finds `ThreadPanel.tsx`). Empty lists recent files.
    pub query: String,
    pub limit: Option<u32>,
    /// Folders too, for `@` mentions.
    #[serde(default)]
    pub include_dirs: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FilesSearchResult {
    /// Best first. Ignored files are left out.
    pub entries: Vec<FileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FilesGrepParams {
    pub workspace: WorkspaceRef,
    pub query: String,
    #[serde(default)]
    pub regex: bool,
    #[serde(default)]
    pub case_sensitive: bool,
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GrepMatch {
    pub path: String,
    pub line: u32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FilesGrepResult {
    pub matches: Vec<GrepMatch>,
    /// There were more than `limit`.
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FilesOpenParams {
    pub workspace: WorkspaceRef,
    /// `""` for the workspace folder itself.
    pub path: String,
    pub line: Option<u32>,
    /// "editor" (the one in settings), "file_manager", or "default" (the system's program
    /// for that kind of file).
    pub with: String,
    /// The editor from settings (`editor`): "vscode", "cursor", "windsurf", "zed",
    /// "sublime", "idea", "webstorm", or a command line with `{file}` and `{line}`.
    #[serde(default)]
    pub editor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FilesChangedEvent {
    pub workspace: WorkspaceRef,
    /// The paths that changed, or empty for "many: look again".
    pub paths: Vec<String>,
}

methods! {
    FilesList = "files.list": FilesListParams => FilesListResult;
    FilesRead = "files.read": FilePathParams => FilesReadResult;
    FilesWrite = "files.write": FilesWriteParams => Empty;
    FilesSearch = "files.search": FilesSearchParams => FilesSearchResult;
    FilesGrep = "files.grep": FilesGrepParams => FilesGrepResult;
    FilesOpen = "files.open": FilesOpenParams => Empty;
    /// Start, and stop, being told about changes on disk in a workspace (`files.changed`).
    FilesWatch = "files.watch": WorkspaceParams => Empty;
    FilesUnwatch = "files.unwatch": WorkspaceParams => Empty;
}

/// Only a workspace.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct WorkspaceParams {
    pub workspace: WorkspaceRef,
}

events! {
    FilesChanged = "files.changed": FilesChangedEvent;
}
