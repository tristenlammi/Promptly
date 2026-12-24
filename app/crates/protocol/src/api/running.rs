//! What is running: the servers that agents of this app started and left listening (a dev
//! server, the app being built), so the person can see them, open them and stop them.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::Empty;
use crate::methods;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct RunningServer {
    /// The program's process id. 0 for a folder's files that the app serves itself.
    pub pid: u32,
    pub port: u16,
    /// Where it answers: `http://localhost:5173`.
    pub url: String,
    /// The program's name ("node").
    pub name: String,
    /// How it was started, cut to a length.
    pub command: String,
    /// The project it belongs to, when the app can tell.
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RunningListResult {
    pub servers: Vec<RunningServer>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct RunningStopParams {
    /// 0 for a folder's files that the app serves itself, which `port` then names.
    pub pid: u32,
    #[serde(default)]
    pub port: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct RunningStartParams {
    pub project_id: String,
    /// Stop it if it is running and start it afresh.
    #[serde(default)]
    pub restart: bool,
    /// Start it from this conversation's folder instead of the Main chat's.
    #[serde(default)]
    pub thread_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct RunningStartResult {
    /// Where it answers: `http://localhost:5173`. `None` for a program with a window of its
    /// own, which is open then, and for one used from a terminal.
    pub url: Option<String>,
    /// For a program used from a terminal: the command to run there. Nothing was started.
    #[serde(default)]
    pub terminal: Option<String>,
}

methods! {
    /// Start the project's own app for the person, from the project's folder, the way the
    /// project's start command says (or by serving its files when it is a plain page).
    /// One that is running already is answered with, unless `restart` or the code has new
    /// commits since it started.
    RunningStart = "running.start": RunningStartParams => RunningStartResult;
    /// The servers started under this app that are listening now.
    RunningList = "running.list": Empty => RunningListResult;
    /// Stop one of them, and whatever it started. Only one that `running.list` names.
    RunningStop = "running.stop": RunningStopParams => Empty;
}
