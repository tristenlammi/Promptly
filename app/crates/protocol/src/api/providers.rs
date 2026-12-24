//! The agents this computer has: which are installed, whether the person is signed in, and
//! which models each offers.
//!
//! A provider is somebody else's agent program (Claude Code, Codex, Antigravity CLI, ...) that the
//! engine starts as a child process. The person signs in to that program themselves, the way
//! its maker intends; the engine never sees, stores or forwards a credential.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{Effort, Empty};
use crate::{events, methods};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProviderInfo {
    /// Stable id: "claude", "codex", "antigravity", "opencode", "copilot", "fake".
    pub id: String,
    pub name: String,
    pub installed: bool,
    pub version: Option<String>,
    /// Where its program was found.
    pub path: Option<String>,
    pub auth: AuthState,
    pub models: Vec<ModelInfo>,
    pub capabilities: Capabilities,
    /// What to tell someone who does not have it: a sentence and a command to run.
    pub install_hint: Option<Hint>,
    /// What to tell someone who is not signed in.
    pub sign_in_hint: Option<Hint>,
    /// Why it cannot be used, when it is installed but something is wrong (too old, broken).
    pub problem: Option<String>,
    /// A newer version is out.
    #[serde(default)]
    pub update: Option<ProviderUpdate>,
}

/// A newer version of an installed agent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProviderUpdate {
    pub version: String,
    /// The app can bring it up to date (`providers.update`). Otherwise the person does it the
    /// way they installed it.
    pub can_update: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProvidersUpdateParams {
    pub provider_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct AuthState {
    pub status: AuthStatus,
    /// The account's name or email, if the program says.
    pub account: Option<String>,
    /// The plan it is on ("Max", "Plus", "API key"), if the program says.
    pub plan: Option<String>,
    /// How it is signed in: "subscription" or "api_key". An API key in the environment makes
    /// some programs bill the key instead of the plan, which the person should be told.
    #[serde(default)]
    pub method: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AuthStatus {
    SignedIn,
    SignedOut,
    /// The program cannot be asked without starting a turn.
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Hint {
    pub text: String,
    /// A command the person can run in a terminal, if there is one.
    pub command: Option<String>,
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ModelInfo {
    /// What is handed to the provider.
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub is_default: bool,
    /// The thinking levels this model takes. Empty when it has no such setting.
    pub efforts: Vec<Effort>,
    pub default_effort: Option<Effort>,
    pub images: bool,
}

/// What a provider can do, so the UI can hide what it cannot.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Capabilities {
    pub plan_mode: bool,
    /// It asks before acting, and can be answered.
    pub approvals: bool,
    pub questions: bool,
    pub images: bool,
    /// A thread can be picked up again after the app restarts.
    pub resume: bool,
    pub interrupt: bool,
    /// Its own slash commands, to offer in the composer.
    pub slash_commands: Vec<SlashCommand>,
    pub mcp: bool,
    pub sub_agents: bool,
    /// A side chat can branch off a conversation: it knows what was said so far and adds
    /// nothing to it.
    #[serde(default)]
    pub side_chat: bool,
    /// The agent can be given a goal: a condition it keeps working towards, checked after
    /// each round, until it is met or cleared.
    #[serde(default)]
    pub goals: bool,
    /// The agent's MCP servers can be listed, added and removed through its own program.
    #[serde(default)]
    pub mcp_settings: bool,
    /// A conversation can be picked up from an earlier turn: a fork of a thread, or going
    /// back to an earlier message, keeps what the agent knew up to there.
    #[serde(default)]
    pub fork: bool,
    /// The agent takes the app's permission rules (allow, ask, never) when it is started.
    #[serde(default)]
    pub permission_rules: bool,
    /// The agent can be given the app's tools for the preview of the running app.
    #[serde(default)]
    pub agent_preview: bool,
    /// The person's own helper agents (sub-agents) can be listed, written and removed.
    #[serde(default)]
    pub custom_agents: bool,
    /// The agent can be given the app's tool for handing work to the team's helpers.
    #[serde(default)]
    pub team_lead: bool,
    /// The agent takes the app's hooks when it is started.
    #[serde(default)]
    pub hooks: bool,
    /// The agent can take a message in the middle of a turn (steering). Without it such a
    /// message waits its turn.
    #[serde(default)]
    pub steer: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct SlashCommand {
    pub name: String,
    pub description: Option<String>,
    /// What to type after the name, in the agent's own words ("[path]").
    #[serde(default)]
    pub argument_hint: Option<String>,
    /// A command of the program itself, or a skill somebody wrote. `None` when the agent
    /// does not say.
    #[serde(default)]
    pub kind: Option<CommandKind>,
    /// Where a skill comes from, in the agent's own words ("project", "user", a plugin).
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum CommandKind {
    Command,
    Skill,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProvidersListResult {
    pub providers: Vec<ProviderInfo>,
}

/// How much of the person's plan is left, when the provider says.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct RateLimits {
    pub provider_id: String,
    pub windows: Vec<RateWindow>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct RateWindow {
    /// "5 hours", "week", "week (Fable)".
    pub label: String,
    /// How much of the window is used, from 0 to 100 (a percentage, not a fraction).
    /// `None` when the provider gives only a status and a reset time.
    pub used_percent: Option<f64>,
    /// What the provider calls the state of this window ("allowed", "warning", "rejected"), if it says.
    #[serde(default)]
    pub status: Option<String>,
    #[ts(type = "number | null")]
    pub resets_at: Option<i64>,
    /// How long the window is, in minutes.
    #[serde(default)]
    pub minutes: Option<u32>,
    /// The models that count against it, by what they are called together ("Fable",
    /// "Gemini"). `None`: every model does.
    #[serde(default)]
    pub group: Option<String>,
    /// The names those models are known by: a model whose id or name holds one of them
    /// counts. Empty when every model does.
    #[serde(default)]
    pub models: Vec<String>,
}

impl RateWindow {
    /// Whether work on a model counts against this window. `model`: its id and its name.
    pub fn counts(&self, model: &str) -> bool {
        let model = model.to_lowercase();
        self.models.is_empty()
            || self
                .models
                .iter()
                .any(|m| model.contains(&m.to_lowercase()))
    }
}

impl RateLimits {
    /// The windows work on a model counts against; every one when none is known to fit it.
    pub fn windows_of(&self, model: &str) -> Vec<&RateWindow> {
        let fit: Vec<_> = self.windows.iter().filter(|w| w.counts(model)).collect();
        if fit.is_empty() {
            self.windows.iter().collect()
        } else {
            fit
        }
    }
}

/// What the app knows of how much of each subscription is used.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProvidersUsageResult {
    /// What each agent last said of its limits. An agent that never says is not here.
    pub limits: Vec<KnownLimits>,
    /// How many turns each agent has run in the last 24 hours, counted by the app.
    pub turns_last_day: Vec<ProviderTurns>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct KnownLimits {
    pub limits: RateLimits,
    /// When the agent said so.
    #[ts(type = "number")]
    pub seen_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProviderTurns {
    pub provider_id: String,
    pub turns: u32,
}

methods! {
    /// How much of each subscription is used, as far as the app knows.
    ProvidersUsage = "providers.usage": Empty => ProvidersUsageResult;
    /// What is known now. Answers at once from the last look.
    ProvidersList = "providers.list": Empty => ProvidersListResult;
    /// Look again (after the person installed something or signed in).
    ProvidersRefresh = "providers.refresh": Empty => ProvidersListResult;
    /// Bring an installed agent up to date with its own update command. Answers when that is
    /// over, which can take minutes. Refused while the agent is working.
    ProvidersUpdate = "providers.update": ProvidersUpdateParams => ProvidersListResult;
}

events! {
    ProvidersChanged = "providers.changed": ProvidersListResult;
    ProvidersLimits = "providers.limits": RateLimits;
}
