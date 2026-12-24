//! Projects: the folders the person works in.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::threads::Thread;
use crate::common::Empty;
use crate::{events, methods};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Project {
    pub id: String,
    pub name: String,
    /// The folder, as an absolute path on this computer.
    pub path: String,
    /// False when the folder has gone (moved, deleted, a drive not plugged in).
    pub exists: bool,
    pub is_git: bool,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number")]
    pub last_opened_at: i64,
    /// What a new thread here starts with. `None` falls back to the settings.
    pub default_provider: Option<String>,
    pub default_model: Option<String>,
    /// Commands the person runs often here ("dev", "test"), offered as buttons.
    pub scripts: Vec<ProjectScript>,
    /// Run in every new worktree of this project before its first turn (`npm install`).
    pub setup_command: Option<String>,
    /// What agents may do without asking, must ask about, and may never do in this project,
    /// on top of the rules for every project.
    #[serde(default)]
    pub permission_rules: crate::common::PermissionRules,
    /// The helpers a thread's agent can hand work to in this project, on top of the ones
    /// for every project.
    #[serde(default)]
    pub team: Vec<crate::api::team::Helper>,
    /// Commands the agent's program runs at moments in its work in this project, on top of
    /// the ones for every project.
    #[serde(default)]
    pub hooks: Vec<crate::common::Hook>,
    /// How the project's team is run: its orchestrator's thread, its memory, its limits.
    #[serde(default)]
    pub setup: ProjectSetup,
    /// Which picture the project's own icon is, when its files hold one: changes when the
    /// icon does. The picture itself is `projects.icon`.
    #[serde(default)]
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProjectIcon {
    pub version: Option<String>,
    /// A `data:` address of the picture. `None`: the project has none (any more).
    pub data: Option<String>,
}

/// What kind of app a project is: how it is started, and what there is to look at then.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AppKind {
    /// Pages in a browser, with or without a server behind them.
    Web,
    /// A program with a window of its own.
    Desktop,
    Phone,
    Game,
    /// A program used from a terminal.
    Cli,
    /// Nothing to start: a library, documents, data.
    Library,
}

/// How a project's team is run. The orchestrator itself is the project's default agent and
/// model.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProjectSetup {
    /// The thread the person talks to the orchestrator in ("Main"). `None` until it is first
    /// opened. Kept by the engine: `projects.update` never changes it.
    #[serde(default)]
    pub main_thread: Option<String>,
    /// How hard the orchestrator thinks. `None`: the settings' default.
    #[serde(default)]
    pub orchestrator_effort: Option<crate::common::Effort>,
    /// The agent that keeps the project's map up to date. `None`: no written notes, only
    /// what the app reads from the code itself.
    #[serde(default)]
    pub memory: Option<AgentChoice>,
    #[serde(default)]
    pub usage: UsagePolicy,
    /// A command that says whether work is sound (`npm test`, `cargo test`), run on a
    /// helper's work before it is merged. `None`: no such check.
    #[serde(default)]
    pub check_command: Option<String>,
    /// What kind of app it is. `None`: nobody has said, and its files do not tell.
    #[serde(default)]
    pub app_kind: Option<AppKind>,
    /// How the app being built is started (`npm run dev -- --port {port}`), so the app can
    /// start an agent's copy of it on a free port: `{port}` is replaced with the port, and
    /// the `PORT` environment variable holds it. `{data}` is replaced with a folder for that
    /// copy's own data. `None`: a folder with an `index.html` has its files served as they
    /// are; for anything else the orchestrator works the command out and keeps it here.
    #[serde(default)]
    pub run_command: Option<String>,
    /// False until the person has been through the project's setup once.
    #[serde(default)]
    pub done: bool,
    /// Faults reported against the project, and whether they are fixed without asking.
    #[serde(default)]
    pub issues: crate::api::issues::IssuesSetup,
    /// What the person is notified of in this project, while notifications are on at all.
    #[serde(default)]
    pub notify: NotifyLevel,
    /// Whether the orchestrator's plans start by themselves or wait for the person.
    #[serde(default)]
    pub plans: PlansMode,
    /// What of the person's own setup for an agent its helpers are started with.
    #[serde(default)]
    pub helper_loads: HelperLoads,
    /// Who reads everyday work before it is merged. `None`: the app picks a cheaper model of
    /// the orchestrator's own agent. Work that matters is read on the orchestrator's model.
    #[serde(default)]
    pub reviewer: Option<AgentChoice>,
}

/// What helpers load of the person's own setup for their agent. Every one of these is read
/// again with every step a helper takes, whether it is used or not, so all are off until the
/// person says otherwise. Tool servers added to the agent itself, and the project's own
/// connectors, are always there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct HelperLoads {
    /// The plugins the person turned on for every project.
    #[serde(default)]
    pub plugins: bool,
    /// The connectors of the person's account (mail, drive and the like).
    #[serde(default)]
    pub connectors: bool,
    /// What each skill is for. Off: a helper sees their names only, and can still use them.
    #[serde(default)]
    pub skills: bool,
}

/// What becomes of a plan the orchestrator makes for its team. It says nothing of what an
/// agent may do without asking: that is [`crate::common::Access`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PlansMode {
    /// It starts at once: the orchestrator decides who does what, and asks only about what
    /// the person alone can decide.
    #[default]
    HandsOff,
    /// It waits for the person, who may change the steps, the helpers and the order first.
    FineTune,
}

/// What a project notifies the person of, while they are looking elsewhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum NotifyLevel {
    /// Whenever a conversation the person talks in finishes, fails or waits for them.
    #[default]
    All,
    /// Only when something waits for them or has failed.
    NeedsYou,
    /// Nothing.
    Off,
}

/// An agent and one of its models.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct AgentChoice {
    pub provider_id: String,
    /// `None`: the agent's own default model.
    pub model: Option<String>,
}

/// The name of a set of limits. `Custom` is whatever the person set by hand.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum UsagePreset {
    Light,
    #[default]
    Balanced,
    AllOut,
    Custom,
}

/// Which helper the orchestrator is told to reach for when several could do a task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ModelChoice {
    /// The cheapest one that can do the task.
    #[default]
    Cheapest,
    /// The one best suited, cost second.
    Suited,
    /// The strongest one, whatever it costs.
    Strongest,
}

/// How hard a project's team may push the person's subscriptions.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct UsagePolicy {
    pub preset: UsagePreset,
    /// How many helpers may work at the same moment (1 to 50).
    pub helpers_at_once: u32,
    pub model_choice: ModelChoice,
    /// No new work goes to an agent whose subscription is used this far (percent, 1 to
    /// 100). 100: never held back.
    pub slow_at_percent: u32,
    /// The most of a subscription's week one plan may use (percentage points, 1 to 100)
    /// before no more of it is handed out until the person says so. `None`: no such limit.
    /// It is no part of a preset.
    #[serde(default)]
    pub plan_limit_percent: Option<u32>,
}

pub const MAX_HELPERS_AT_ONCE: u32 = 50;

impl UsagePolicy {
    /// The numbers a preset stands for. `Custom` has none of its own.
    pub fn of(preset: UsagePreset) -> Option<Self> {
        let (helpers_at_once, model_choice, slow_at_percent) = match preset {
            UsagePreset::Light => (1, ModelChoice::Cheapest, 60),
            UsagePreset::Balanced => (2, ModelChoice::Cheapest, 80),
            UsagePreset::AllOut => (6, ModelChoice::Strongest, 95),
            UsagePreset::Custom => return None,
        };
        Some(Self {
            preset,
            helpers_at_once,
            model_choice,
            slow_at_percent,
            plan_limit_percent: None,
        })
    }

    /// What is wrong with it, in words for the person.
    pub fn fault(&self) -> Option<String> {
        if self.helpers_at_once == 0 || self.helpers_at_once > MAX_HELPERS_AT_ONCE {
            return Some(format!(
                "Helpers at once must be between 1 and {MAX_HELPERS_AT_ONCE}."
            ));
        }
        if self.slow_at_percent == 0 || self.slow_at_percent > 100 {
            return Some("The slow-down point must be between 1 and 100 percent.".into());
        }
        if self.plan_limit_percent.is_some_and(|p| p == 0 || p > 100) {
            return Some("The limit for one plan must be between 1 and 100 percent.".into());
        }
        None
    }
}

impl Default for UsagePolicy {
    fn default() -> Self {
        Self::of(UsagePreset::Balanced).expect("balanced has numbers")
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProjectScript {
    pub name: String,
    pub command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProjectsListResult {
    pub projects: Vec<Project>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProjectsAddParams {
    /// An absolute path to an existing folder. Adding a folder that is already a project
    /// answers with that project.
    pub path: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProjectRef {
    pub project_id: String,
    /// `projects.remove` only: also remove the worktrees of the project's worktree threads
    /// (and their branches), each only if it holds no uncommitted work. Without it they are
    /// left on disk and listed in the answer.
    #[serde(default)]
    pub remove_worktrees: Option<bool>,
}

/// A worktree thread's folder that `projects.remove` left on disk.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct WorktreeLeft {
    pub thread_id: String,
    pub title: String,
    /// The worktree's folder, absolute.
    pub path: String,
    pub branch: Option<String>,
    /// Why it was not removed when it was asked to be (uncommitted work, ...). `None` when
    /// removing worktrees was not asked for.
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProjectsRemoveResult {
    /// The worktree threads whose folders are still on disk, so the UI can say so. `None` or
    /// empty when there are none.
    #[serde(default)]
    pub worktrees_left: Option<Vec<WorktreeLeft>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProjectsUpdateParams {
    pub project_id: String,
    pub name: Option<String>,
    /// For these: leave the field out to keep it, send `null` to clear it.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "double_option"
    )]
    #[ts(optional, type = "string | null")]
    pub default_provider: Option<Option<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "double_option"
    )]
    #[ts(optional, type = "string | null")]
    pub default_model: Option<Option<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "double_option"
    )]
    #[ts(optional, type = "string | null")]
    pub setup_command: Option<Option<String>>,
    pub scripts: Option<Vec<ProjectScript>>,
    /// The project's own rules, whole. Left out: kept as they are.
    #[serde(default)]
    pub permission_rules: Option<crate::common::PermissionRules>,
    /// The project's own helpers, whole. Left out: kept as they are.
    #[serde(default)]
    pub team: Option<Vec<crate::api::team::Helper>>,
    /// The project's own hooks, whole. Left out: kept as they are.
    #[serde(default)]
    pub hooks: Option<Vec<crate::common::Hook>>,
    /// How the team is run, whole (its `main_thread` is ignored). Left out: kept as it is.
    #[serde(default)]
    pub setup: Option<ProjectSetup>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProjectsPlansParams {
    pub project_id: String,
    pub plans: PlansMode,
}

/// `Some(None)` for an explicit `null`, `None` for a field left out.
pub mod double_option {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<T: Serialize, S: Serializer>(
        value: &Option<Option<T>>,
        s: S,
    ) -> Result<S::Ok, S::Error> {
        match value {
            Some(inner) => inner.serialize(s),
            None => s.serialize_none(),
        }
    }
    pub fn deserialize<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
        d: D,
    ) -> Result<Option<Option<T>>, D::Error> {
        Option::<T>::deserialize(d).map(Some)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ProjectsUsageParams {
    pub project_id: String,
    /// Only turns started since then (milliseconds). Left out: all of them.
    #[serde(default)]
    #[ts(type = "number | null")]
    pub since: Option<i64>,
}

/// What a conversation of a project was for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum UsedFor {
    /// The person talked there: the orchestrator's, or another chat of theirs.
    Chat,
    /// A helper's task.
    Helper,
    /// Another's work was read.
    Review,
}

/// What one conversation used.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ConversationUsage {
    pub thread_id: String,
    pub title: String,
    pub used_for: UsedFor,
    /// A review: the run whose work was read.
    #[serde(default)]
    pub reviews: Option<String>,
    pub provider_id: String,
    pub model: Option<String>,
    pub turns: u32,
    /// How many of those turns the agent gave figures for. Some agents never do.
    pub told: u32,
    #[ts(type = "number")]
    pub input_tokens: u64,
    #[ts(type = "number")]
    pub cached_input_tokens: u64,
    #[ts(type = "number")]
    pub output_tokens: u64,
    pub cost_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProjectsUsageResult {
    /// Every conversation that had a turn in that time, the dearest first.
    pub conversations: Vec<ConversationUsage>,
}

methods! {
    /// What each conversation of a project used, by the agents' own figures.
    ProjectsUsage = "projects.usage": ProjectsUsageParams => ProjectsUsageResult;
    ProjectsList = "projects.list": Empty => ProjectsListResult;
    ProjectsAdd = "projects.add": ProjectsAddParams => Project;
    ProjectsUpdate = "projects.update": ProjectsUpdateParams => Project;
    /// Forgets the project and its threads. The folder itself is never touched.
    ProjectsRemove = "projects.remove": ProjectRef => ProjectsRemoveResult;
    /// The project's Main thread, where the person talks to the orchestrator. Made the first
    /// time it is asked for.
    ProjectsMain = "projects.main": ProjectRef => Thread;
    /// Whether the orchestrator's plans start by themselves, without touching the rest of
    /// the project's setup.
    ProjectsPlans = "projects.plans": ProjectsPlansParams => Project;
    /// The picture that is the project's own icon.
    ProjectsIcon = "projects.icon": ProjectRef => ProjectIcon;
}

events! {
    /// The list changed in any way: sent whole.
    ProjectsChanged = "projects.changed": ProjectsListResult;
}
