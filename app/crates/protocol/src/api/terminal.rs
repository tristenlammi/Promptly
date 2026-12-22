//! Terminals: the person's own shell in a workspace, and a project's scripts.
//!
//! These are the person's terminals. An agent's commands run inside its provider, not here.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{Empty, WorkspaceRef};
use crate::{events, methods};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Terminal {
    pub id: String,
    pub workspace: WorkspaceRef,
    pub title: String,
    pub cwd: String,
    pub cols: u16,
    pub rows: u16,
    /// `None` while it runs.
    pub exit_code: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TerminalOpenParams {
    pub workspace: WorkspaceRef,
    pub cols: u16,
    pub rows: u16,
    pub title: Option<String>,
    /// Run this in the shell and stay open afterwards. `None` for an empty prompt.
    pub command: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TerminalRef {
    pub terminal_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TerminalWriteParams {
    pub terminal_id: String,
    /// What was typed, as the terminal would send it.
    pub data: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TerminalResizeParams {
    pub terminal_id: String,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TerminalListParams {
    /// `None` for every terminal.
    pub workspace: Option<WorkspaceRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TerminalListResult {
    pub terminals: Vec<Terminal>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TerminalAttachResult {
    pub terminal: Terminal,
    /// What it has printed so far (the last 256 KB), to redraw a terminal after a reload.
    pub scrollback: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TerminalOutputEvent {
    pub terminal_id: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TerminalExitedEvent {
    pub terminal_id: String,
    pub exit_code: Option<i32>,
}

methods! {
    TerminalOpen = "terminal.open": TerminalOpenParams => Terminal;
    TerminalList = "terminal.list": TerminalListParams => TerminalListResult;
    TerminalAttach = "terminal.attach": TerminalRef => TerminalAttachResult;
    TerminalWrite = "terminal.write": TerminalWriteParams => Empty;
    TerminalResize = "terminal.resize": TerminalResizeParams => Empty;
    /// Ends the shell and everything it started.
    TerminalClose = "terminal.close": TerminalRef => Empty;
}

events! {
    TerminalOutput = "terminal.output": TerminalOutputEvent;
    TerminalExited = "terminal.exited": TerminalExitedEvent;
}
