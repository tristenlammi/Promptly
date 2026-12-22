//! The person's settings. One document, kept by the engine so every window agrees.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::common::{Access, Effort, Empty, Mode};
use crate::{events, methods};

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Settings {
    /// "system", "light" or "dark".
    #[serde(default = "default_theme")]
    pub theme: String,
    /// What a new thread starts with, when the project does not say.
    #[serde(default)]
    pub default_provider: Option<String>,
    #[serde(default)]
    pub default_model: Option<String>,
    #[serde(default)]
    pub default_effort: Option<Effort>,
    #[serde(default)]
    pub default_mode: Mode,
    #[serde(default)]
    pub default_access: Access,
    /// A new thread gets its own git worktree unless the person says otherwise.
    #[serde(default)]
    pub worktree_by_default: bool,
    /// An archived thread's worktree is removed by itself after this many days without
    /// use, when nothing in it would be lost (all committed, and merged or pushed). 0: never.
    #[serde(default = "two_weeks")]
    pub worktree_cleanup_days: u32,
    /// A thread the person talks in has its conversation compacted by its agent, between
    /// turns, once it holds this many tokens (the person picks 150,000 to 1,000,000). A
    /// model whose context is smaller than that is compacted when nine tenths of it is used.
    #[serde(default = "compact_default")]
    pub compact_at_tokens: u32,
    /// The editor "Open in editor" starts: "vscode", "cursor", "zed", or a command line.
    #[serde(default)]
    pub editor: Option<String>,
    /// Notify when a turn finishes or needs the person, while the window is not in front.
    #[serde(default = "yes")]
    pub notifications: bool,
    /// The computer is kept from going to sleep by itself while a turn is running.
    #[serde(default = "yes")]
    pub keep_awake: bool,
    /// When the app starts and finds helpers that were cut off by its closing, the
    /// coordinating agent is told at once and picks their work up again, and issue fixes
    /// that were cut off start again. Off: it is told with the person's next message, and
    /// the fixes wait to be asked for.
    #[serde(default = "yes")]
    pub resume_work: bool,
    /// A thread's agent coordinates when it has a team: it talks with the person and hands
    /// the work to its helpers, who go on working while it is free to answer. Off: the
    /// agent does the work and may also hand some over.
    #[serde(default = "yes")]
    pub orchestrate: bool,
    /// A coordinating agent may do a piece of work itself when that is plainly the best
    /// way (something quick and small); it still leans on its helpers. Off: it cannot edit
    /// files at all, and every change goes to a helper.
    #[serde(default = "yes")]
    pub orchestrator_edits: bool,
    /// What agents may do without asking, must ask about, and may never do, in every
    /// project. A project adds its own.
    #[serde(default)]
    pub permission_rules: crate::common::PermissionRules,
    /// Commands the agent's program runs at moments in its work, in every project. A
    /// project adds its own.
    #[serde(default)]
    pub hooks: Vec<crate::common::Hook>,
    /// The helpers a thread's agent can hand work to, in every project. A project adds its
    /// own.
    #[serde(default)]
    pub team: Vec<crate::api::team::Helper>,
    /// Agents are given tools to open, read, click and type in the preview of the running
    /// app, so they can look at what they built.
    #[serde(default = "yes")]
    pub agent_preview: bool,
    /// Agents are given tools to use the app's browser window: open a web page, read it,
    /// click, type and take a picture of it. The desktop app only.
    #[serde(default = "yes")]
    pub agent_browser: bool,
    /// Key bindings the person changed: action id to key chord.
    #[serde(default)]
    #[ts(type = "Record<string, string>")]
    pub keybindings: std::collections::BTreeMap<String, String>,
    /// Anything the UI wants to remember that the engine does not need to understand.
    #[serde(default)]
    pub ui: Value,
}

fn default_theme() -> String {
    "system".into()
}
fn two_weeks() -> u32 {
    14
}
fn compact_default() -> u32 {
    150_000
}
fn yes() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        serde_json::from_value(serde_json::json!({})).expect("every field has a default")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct SettingsUpdateParams {
    /// A JSON merge patch (RFC 7396) laid over the settings: only what is named changes,
    /// `null` puts a field back to its default.
    pub patch: Value,
}

methods! {
    SettingsGet = "settings.get": Empty => Settings;
    SettingsUpdate = "settings.update": SettingsUpdateParams => Settings;
}

events! {
    SettingsChanged = "settings.changed": Settings;
}
