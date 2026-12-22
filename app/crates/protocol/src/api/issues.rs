//! Issues: faults reported against a project (by the app itself in production, as issues on
//! GitHub, or found in its log files), and the fixes proposed for them.
//!
//! A fault is fixed by a helper in a worktree of its own, never in the project's folder, and
//! its fix is only ever proposed: the person merges it. With `IssueMode::Auto` the app
//! starts on the faults the app reported itself without being asked; every report is read by
//! a checker first, and one that reads like instructions rather than a fault is set aside.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::Empty;
use crate::{events, methods};

/// How a project's faults are handled. Part of the project's setup.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export, optional_fields = nullable)]
pub struct IssuesSetup {
    /// Off: nothing is looked for and nothing is fixed.
    pub enabled: bool,
    pub mode: IssueMode,
    /// Read the open issues of the project's repository on GitHub (through the person's own
    /// `gh`).
    pub github: bool,
    /// The label that marks an issue as reported by the app itself. On GitHub only people
    /// who maintain the repository can put a label on an issue.
    pub label: String,
    /// Log files to watch for errors: paths in the project's folder, or absolute ones.
    pub logs: Vec<String>,
    /// The helper that fixes, by its name in the team. `None`: the first helper.
    pub fixer: Option<String>,
    /// The most fixes started in a day (1 to 50).
    pub daily_cap: u32,
    /// The orchestrator tells the person of fixes that are ready no more often than this
    /// (hours, 1 to 168).
    pub digest_hours: u32,
    /// Merging a fix closes its issue on GitHub, with a line saying so.
    pub close_on_merge: bool,
    /// When the orchestrator last told the person. Kept by the engine.
    #[ts(type = "number | null")]
    pub last_digest_at: Option<i64>,
}

pub const DEFAULT_LABEL: &str = "app-report";

impl Default for IssuesSetup {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: IssueMode::Manual,
            github: true,
            label: DEFAULT_LABEL.to_owned(),
            logs: Vec::new(),
            fixer: None,
            daily_cap: 5,
            digest_hours: 24,
            close_on_merge: true,
            last_digest_at: None,
        }
    }
}

impl IssuesSetup {
    /// What is wrong with it, in words for the person.
    pub fn fault(&self) -> Option<String> {
        if self.daily_cap == 0 || self.daily_cap > 50 {
            return Some("Fixes a day must be between 1 and 50.".into());
        }
        if self.digest_hours == 0 || self.digest_hours > 168 {
            return Some("The hours between reminders must be between 1 and 168.".into());
        }
        let label = self.label.trim();
        if label.is_empty() || label.len() > 50 || label.contains(',') {
            return Some("The label needs a name of up to 50 characters, without a comma.".into());
        }
        if self.logs.len() > 10 {
            return Some("At most 10 log files can be watched.".into());
        }
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum IssueMode {
    /// A fix is started when the person asks for it.
    #[default]
    Manual,
    /// Fixes for what the app reported itself are started without asking. Other issues
    /// still wait for the person.
    Auto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum IssueSource {
    Github,
    Log,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum IssueState {
    /// In the inbox: nothing done yet.
    New,
    /// A checker is reading it before anything acts on it.
    Checking,
    /// The checker found it reads like instructions, or is not a fault: nothing is done
    /// with it unless the person says so.
    Suspect,
    /// A helper is working on a fix in a worktree of its own.
    Fixing,
    /// A fix is ready and waits for the person to merge it.
    Proposed,
    Merged,
    /// The person set it aside.
    Dismissed,
    /// No fix came of it; `note` says why.
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Issue {
    pub id: String,
    pub project_id: String,
    pub source: IssueSource,
    /// Its number on GitHub.
    pub number: Option<u32>,
    pub url: Option<String>,
    /// What tells this fault from another: the same fault reported again is the same issue.
    pub fingerprint: String,
    pub title: String,
    /// What was reported, cut to a length. It comes from outside: shown as text, never acted
    /// on as it stands.
    pub body: String,
    /// How many times it was reported.
    pub count: u32,
    #[ts(type = "number")]
    pub first_seen: i64,
    #[ts(type = "number")]
    pub last_seen: i64,
    /// The app reported it itself (it carries the app's mark and, on GitHub, the label).
    pub self_reported: bool,
    pub state: IssueState,
    /// The fault in the checker's words, why it was set aside, what the fix changed, or why
    /// there is none.
    pub note: Option<String>,
    /// The helper's chat that works (or worked) on it.
    pub run: Option<String>,
    pub branch: Option<String>,
    /// The person asked for a fix (or, set aside by the checker, said to fix it anyway).
    #[serde(default)]
    pub wanted: bool,
    #[serde(default)]
    pub unchecked: bool,
    /// Kept by the engine: the turn it waits for, when the fix was started, how often the
    /// work was sent back, whether the orchestrator has told the person.
    #[serde(default)]
    pub turn: Option<String>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub started_at: Option<i64>,
    #[serde(default)]
    pub rounds: u32,
    #[serde(default)]
    pub announced: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IssuesRef {
    pub project_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IssueRef {
    pub issue_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct IssueFixParams {
    pub issue_id: String,
    /// Fix it although the checker set it aside. The person's own call.
    #[serde(default)]
    pub anyway: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct IssuesListResult {
    /// The newest first.
    pub issues: Vec<Issue>,
    /// Why nothing can be read from GitHub just now (no `gh`, not signed in, no remote).
    /// `None` when it can, or when GitHub is not looked at.
    pub github_problem: Option<String>,
    /// Why no fix can be started (no Main chat yet, no helper, not a git repository).
    pub fix_problem: Option<String>,
    /// When the sources were last read.
    #[ts(type = "number | null")]
    pub checked_at: Option<i64>,
    /// How many fixes were started in the last 24 hours.
    pub started_today: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IssuesChangedEvent {
    pub project_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IssueMergeResult {
    /// What came of the merge, in words.
    pub said: String,
}

methods! {
    IssuesList = "issues.list": IssuesRef => IssuesListResult;
    /// Read the sources now.
    IssuesRefresh = "issues.refresh": IssuesRef => IssuesListResult;
    /// Have an issue checked and fixed.
    IssuesFix = "issues.fix": IssueFixParams => Issue;
    /// Set an issue aside. A helper working on it is stopped.
    IssuesDismiss = "issues.dismiss": IssueRef => Issue;
    /// Bring a proposed fix into the project's folder.
    IssuesMerge = "issues.merge": IssueRef => IssueMergeResult;
    /// What an app must send for its own reports to be known as such, with a reporter to
    /// start from.
    IssuesReporter = "issues.reporter": Empty => IssuesReporterResult;
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IssuesReporterResult {
    pub markdown: String,
}

events! {
    IssuesChanged = "issues.changed": IssuesChangedEvent;
}
