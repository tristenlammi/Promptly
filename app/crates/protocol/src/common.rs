//! Small shapes used by more than one area.
//!
//! Ids are opaque strings (the engine makes UUID v7s). Times are milliseconds since 1970 UTC.
//! Paths inside a workspace are relative, with forward slashes, on every system.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// For a method that takes or returns nothing.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Empty {}

/// Which folder a file, git or terminal request is about. The engine turns it into a
/// directory: a project's own folder, or the folder a thread works in (the project's folder,
/// or the thread's own git worktree).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum WorkspaceRef {
    Project { project_id: String },
    Thread { thread_id: String },
}

/// What the agent may do without asking, must always ask about, and may never do, as rules
/// in the agent's own notation (for Claude Code: `Bash(git status)`, `Bash(npm run *)`,
/// `Edit`, `Read(./secrets/**)`, `mcp__server__tool`). The app keeps these itself and hands
/// them to the agent each time it starts one; it reads and writes none of the agent's own
/// settings, whose rules apply as well. A rule that forbids wins over one that allows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PermissionRules {
    #[serde(default)]
    pub allow: Vec<String>,
    #[serde(default)]
    pub ask: Vec<String>,
    #[serde(default)]
    pub deny: Vec<String>,
}

/// The most rules in one list, and the longest a rule may be.
pub const MAX_RULES: usize = 200;
pub const MAX_RULE_CHARS: usize = 300;

impl PermissionRules {
    pub fn is_empty(&self) -> bool {
        self.allow.is_empty() && self.ask.is_empty() && self.deny.is_empty()
    }

    /// These rules and `more`, each rule once.
    pub fn with(&self, more: &PermissionRules) -> PermissionRules {
        let join = |a: &[String], b: &[String]| {
            let mut out: Vec<String> = Vec::new();
            for r in a.iter().chain(b) {
                if !out.contains(r) {
                    out.push(r.clone());
                }
            }
            out
        };
        PermissionRules {
            allow: join(&self.allow, &more.allow),
            ask: join(&self.ask, &more.ask),
            deny: join(&self.deny, &more.deny),
        }
    }

    /// The first rule that cannot be one: empty, too long, with a line break in it, or not
    /// a tool's name with an optional `(...)` after it. `None` when every rule can be.
    pub fn first_bad(&self) -> Option<&str> {
        let ok = |r: &str| {
            let name_end = r.find('(').unwrap_or(r.len());
            let (name, rest) = r.split_at(name_end);
            !name.is_empty()
                && r.chars().count() <= MAX_RULE_CHARS
                && !r.chars().any(char::is_control)
                && name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
                && name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':' | '.' | '*'))
                && (rest.is_empty() || (rest.len() > 2 && rest.ends_with(')')))
        };
        self.allow
            .iter()
            .chain(&self.ask)
            .chain(&self.deny)
            .find(|r| !ok(r))
            .map(String::as_str)
    }

    pub fn too_many(&self) -> bool {
        self.allow.len() > MAX_RULES || self.ask.len() > MAX_RULES || self.deny.len() > MAX_RULES
    }
}

/// What a turn used, as far as the provider says. Every field may be missing.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Usage {
    #[ts(type = "number | null")]
    pub input_tokens: Option<u64>,
    #[ts(type = "number | null")]
    pub output_tokens: Option<u64>,
    #[ts(type = "number | null")]
    pub cached_input_tokens: Option<u64>,
    /// Tokens in the context window now, and its size: the "context left" meter.
    #[ts(type = "number | null")]
    pub context_used: Option<u64>,
    #[ts(type = "number | null")]
    pub context_window: Option<u64>,
    /// What this turn cost, in US dollars, as the provider says: the turn's own share, never
    /// a running total of the conversation. On a subscription it is an estimate of what it
    /// would have cost at API prices, not money spent.
    pub cost_usd: Option<f64>,
}

/// One change to one file, with its patch. Used by timeline items, checkpoints and git.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct FileDiff {
    pub path: String,
    /// The path it had before, when it was renamed.
    pub old_path: Option<String>,
    pub change: ChangeKind,
    pub added: u32,
    pub removed: u32,
    pub binary: bool,
    /// A unified diff of this one file. `None` when binary, too large, or not asked for.
    pub patch: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ChangeKind {
    Added,
    Modified,
    Deleted,
    Renamed,
}

/// How hard the model is asked to think. A provider maps these to what it has and lists the
/// ones it supports in [`crate::api::providers::ModelInfo::efforts`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Effort {
    Minimal,
    Low,
    Medium,
    High,
    #[serde(rename = "xhigh")]
    XHigh,
    Max,
}

/// Whether the agent builds, or only plans and waits for a yes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Mode {
    #[default]
    Build,
    Plan,
}

/// How much the agent may do without asking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Access {
    /// Asks before every edit and every command that changes something. An agent may still
    /// read files and run commands it judges read-only without asking: that line is the
    /// agent's own, and the app does not claim more than it enforces.
    Supervised,
    /// Works in its own folder without asking: edits, builds, tests, deletes there. Asks before
    /// it installs something, goes online or touches anything outside.
    #[default]
    AutoEdit,
    /// Never asks.
    FullAccess,
}

/// When a hook runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum HookEvent {
    /// Before the agent uses a tool. A command that fails stops the tool.
    BeforeTool,
    /// After the agent used a tool (a file was edited, a command ran).
    AfterTool,
    /// When the person's message reaches the agent.
    MessageSent,
    /// When the agent finishes its answer.
    TurnEnd,
    /// When the agent's session starts.
    SessionStart,
}

/// A command of the person's that the agent's program runs at a moment in its work: format
/// a file after every edit, run the tests when it says it is done. The app keeps these
/// itself and hands them to the agent each time it starts one; it reads and writes none of
/// the agent's own settings, whose hooks run as well. The command runs on this computer as
/// the person, in the thread's folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Hook {
    pub event: HookEvent,
    /// For the tool events: which tools it is for, in the agent's notation ("Edit|Write",
    /// "Bash"). None: every tool.
    pub matcher: Option<String>,
    pub command: String,
}

pub const MAX_HOOKS: usize = 50;
pub const MAX_HOOK_COMMAND_CHARS: usize = 2_000;

/// Why these hooks cannot be kept, in words for the person; None when they can.
pub fn hooks_fault(hooks: &[Hook]) -> Option<String> {
    if hooks.len() > MAX_HOOKS {
        return Some(format!("That is too many hooks: {MAX_HOOKS} at most."));
    }
    for h in hooks {
        let command = h.command.trim();
        if command.is_empty() {
            return Some("A hook needs a command to run.".into());
        }
        if command.chars().count() > MAX_HOOK_COMMAND_CHARS || command.contains('\0') {
            return Some(format!(
                "A hook's command is at most {MAX_HOOK_COMMAND_CHARS} characters."
            ));
        }
        if let Some(m) = &h.matcher {
            let tool_event = matches!(h.event, HookEvent::BeforeTool | HookEvent::AfterTool);
            let ok = !m.is_empty()
                && m.len() <= 200
                && m.chars().all(|c| {
                    c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '|' | '*' | '.' | ':')
                });
            if !tool_event {
                return Some("Only a hook on a tool can name which tools it is for.".into());
            }
            if !ok {
                return Some(format!(
                    "\"{}\" can't name tools. Use tool names with | between them: Edit|Write, Bash.",
                    m.chars().take(60).collect::<String>()
                ));
            }
        }
    }
    None
}

#[cfg(test)]
mod hook_tests {
    use super::*;

    fn hook(event: HookEvent, matcher: Option<&str>, command: &str) -> Hook {
        Hook {
            event,
            matcher: matcher.map(str::to_owned),
            command: command.into(),
        }
    }

    #[test]
    fn hooks_are_checked_before_they_are_kept() {
        assert_eq!(
            hooks_fault(&[
                hook(
                    HookEvent::AfterTool,
                    Some("Edit|Write"),
                    "npx prettier --write ."
                ),
                hook(HookEvent::TurnEnd, None, "npm test"),
            ]),
            None
        );
        assert!(hooks_fault(&[hook(HookEvent::TurnEnd, None, "  ")]).is_some());
        assert!(hooks_fault(&[hook(HookEvent::TurnEnd, Some("Bash"), "x")]).is_some());
        assert!(hooks_fault(&[hook(HookEvent::BeforeTool, Some("Bash(rm *)"), "x")]).is_some());
        let many: Vec<_> = (0..51)
            .map(|_| hook(HookEvent::TurnEnd, None, "x"))
            .collect();
        assert!(hooks_fault(&many).is_some());
    }
}
