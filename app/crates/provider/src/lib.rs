//! What an agent provider is, to the engine.
//!
//! A **provider** is somebody else's coding agent (Claude Code, Codex, Antigravity CLI, ...) that
//! is already installed on this computer and that the person has signed in to themselves. An
//! adapter crate (`pp-provider-claude`, ...) starts that program as a child process, speaks
//! its own protocol to it, and translates both ways into the two traits here.
//!
//! The engine knows nothing about any provider beyond these traits.
//!
//! # What every adapter must hold to
//!
//! 1. **No credentials.** An adapter never reads, stores, prints or forwards a token, a key
//!    or a cookie. It starts the vendor's own program and lets it use its own sign-in. It
//!    sets no `*_API_KEY` in the child's environment.
//! 2. **One [`AgentEvent::TurnCompleted`] for every [`AgentSession::start_turn`] that
//!    returned `Ok`**, whatever happens: finished, stopped by [`AgentSession::interrupt`],
//!    failed, or the program died (then also [`AgentEvent::Closed`]).
//! 3. **Nothing is dropped.** A message from the program that has no better kind becomes an
//!    [`ItemKind::Tool`] item or a [`ItemKind::Notice`]; a line that cannot be read at all
//!    is logged with `tracing::warn!` and skipped, and the session carries on.
//! 4. **Item ids** are unique within the session and stable across `ItemStarted`,
//!    `ItemDelta`, `ItemUpdated` and `ItemCompleted` of one item. Every item that was
//!    started is completed (as `Cancelled` if the turn was stopped under it).
//! 5. **The child never outlives the session.** `close` ends it and everything it started;
//!    so does dropping the session (`kill_on_drop`, and on Windows a job object, because
//!    killing a process there does not kill its children).
//! 6. **The working directory is `SessionConfig::cwd`** and nothing else: the adapter passes
//!    no other directory to the program.
//! 7. **`probe` is quick and safe**: it starts no turn, spends nothing, takes a few seconds
//!    at most, and never fails (what it could not learn is `Unknown` or `None`).
//!
//! # Testing an adapter
//!
//! An adapter is split so that the translation (the program's lines in, [`AgentEvent`]s
//! out) is a plain function tested against recorded transcripts in `tests/fixtures/`, with
//! no program started. A second, ignored-by-default test runs the real program when it is
//! installed and signed in.

pub mod attached;
pub mod process;
pub mod testing;

use std::path::{Path, PathBuf};

use pp_protocol::api::providers::{ProviderInfo, RateLimits, SlashCommand};
use pp_protocol::timeline::{
    Answer, ApprovalDecision, ApprovalRequest, DeltaField, InputPart, ItemKind, ItemStatus,
    Question,
};
use pp_protocol::{codes, Access, ApiError, Effort, Mode, Usage};
use tokio::sync::mpsc;

/// Where a session sends what happens. Sending never blocks.
pub type EventSink = mpsc::UnboundedSender<AgentEvent>;

#[async_trait::async_trait]
pub trait Provider: Send + Sync {
    /// "claude", "codex", "antigravity", ... The same as [`ProviderInfo::id`].
    fn id(&self) -> &str;

    /// Is the program here, is the person signed in, which models does it offer.
    async fn probe(&self) -> ProviderInfo;

    /// How much of the person's plan is used, asked of the agent's own program, for one that
    /// can say so without a turn and at no cost. `None` (the default) when it cannot, or did
    /// not answer.
    async fn usage(&self) -> Option<pp_protocol::api::providers::RateLimits> {
        None
    }

    /// The commands and skills that can be typed after `/` when the agent works in `cwd`
    /// (a project has skills of its own). As quick and safe as `probe`. `None` (the default)
    /// when this provider has nothing more to say than `probe` did.
    async fn commands(&self, _cwd: &Path) -> Option<Vec<SlashCommand>> {
        None
    }

    /// The agent's MCP servers, as its own program lists them when it works in `cwd`.
    /// Agents whose servers cannot be managed through their program say so (the default).
    async fn mcp_list(
        &self,
        _cwd: &Path,
    ) -> Result<Vec<pp_protocol::api::mcp::McpServer>, ProviderError> {
        Err(no_mcp())
    }

    /// Add a server through the agent's own program. What the server signs in with is
    /// handed on and kept nowhere.
    async fn mcp_add(
        &self,
        _cwd: &Path,
        _scope: pp_protocol::api::mcp::McpScope,
        _name: &str,
        _server: &pp_protocol::api::mcp::McpServerSpec,
    ) -> Result<(), ProviderError> {
        Err(no_mcp())
    }

    async fn mcp_remove(&self, _cwd: &Path, _name: &str) -> Result<(), ProviderError> {
        Err(no_mcp())
    }

    /// The files this agent reads its standing instructions from when a conversation starts:
    /// in `project` when one is given, and the person's own for every project. Where they
    /// would be, whether or not they exist yet.
    fn memory_files(&self, _project: Option<&Path>) -> Vec<MemorySpot> {
        Vec::new()
    }

    /// The person's own helper agents (sub-agents): the project's when `project` is given,
    /// and the ones they keep for every project. Agents that have none say so (the default).
    async fn agents_list(
        &self,
        _project: Option<&Path>,
    ) -> Result<pp_protocol::api::agents::AgentsListResult, ProviderError> {
        Err(no_agents())
    }

    /// Make a helper agent, or change the one named `replaces`.
    async fn agents_save(
        &self,
        _project: Option<&Path>,
        _scope: pp_protocol::api::agents::AgentScope,
        _agent: &pp_protocol::api::agents::AgentDef,
        _replaces: Option<&str>,
    ) -> Result<pp_protocol::api::agents::AgentEntry, ProviderError> {
        Err(no_agents())
    }

    async fn agents_remove(
        &self,
        _project: Option<&Path>,
        _scope: pp_protocol::api::agents::AgentScope,
        _name: &str,
    ) -> Result<(), ProviderError> {
        Err(no_agents())
    }

    /// Start (or pick up again, when `config.resume` is set) one conversation. The program
    /// may be started here or at the first turn; either way an error that means "cannot
    /// work at all" (not installed, not signed in) is returned from here when it is known.
    async fn start_session(
        &self,
        config: SessionConfig,
        events: EventSink,
    ) -> Result<Box<dyn AgentSession>, ProviderError>;
}

/// One conversation with one agent. Methods take `&self`: the engine calls `interrupt` and
/// `approve` while a turn is streaming.
#[async_trait::async_trait]
pub trait AgentSession: Send + Sync {
    /// Send the person's message. Returns as soon as it is handed over; what the agent does
    /// arrives on the sink, ending with `TurnCompleted`. Called only when no turn is running.
    async fn start_turn(&self, input: TurnInput) -> Result<(), ProviderError>;

    /// Hand the agent a message while a turn is running, for it to take into account now.
    /// `Ok(false)` (the default) means this provider cannot: the engine then queues the
    /// message for after the turn. `Ok(true)` means it was taken into the running turn.
    async fn steer(&self, _input: TurnInput) -> Result<bool, ProviderError> {
        Ok(false)
    }

    /// How a note typed with a denial (`ApprovalDecision::Deny { message }`) reaches the agent.
    ///
    /// `false` (the default): this adapter carries the note itself, in the denial or as a
    /// message of its own right after it. `true`: the agent only trusts what arrives as a
    /// message from the person, and reads text inside a denial as something a tool printed
    /// (seen with Claude Code, which answered such a note with "that didn't come from you"
    /// and tried again). The engine then sends the note as the person's next message itself,
    /// and the adapter's denial says only that one is coming.
    fn denial_note_needs_a_message(&self) -> bool {
        false
    }

    /// Stop the running turn. Not an error when none is running.
    async fn interrupt(&self) -> Result<(), ProviderError>;

    /// Answer an [`AgentEvent::ApprovalRequested`].
    async fn approve(
        &self,
        request_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), ProviderError>;

    /// The app itself says no to an [`AgentEvent::ApprovalRequested`], for the reason given:
    /// the agent goes on at once. An adapter whose `denial_note_needs_a_message` is true has
    /// to say so its own way: no message from the person follows.
    async fn refuse(&self, request_id: &str, why: &str) -> Result<(), ProviderError> {
        let message = Some(why.to_owned());
        self.approve(request_id, ApprovalDecision::Deny { message })
            .await
    }

    /// Answer an [`AgentEvent::QuestionAsked`].
    async fn answer(&self, request_id: &str, answers: Vec<Answer>) -> Result<(), ProviderError>;

    /// End the program. After this nothing more is sent on the sink.
    async fn close(&self);
}

#[derive(Debug, Clone)]
pub struct SessionConfig {
    /// For log lines only.
    pub thread_id: String,
    /// The directory the agent works in, absolute.
    pub cwd: PathBuf,
    pub model: Option<String>,
    pub effort: Option<Effort>,
    pub mode: Mode,
    pub access: Access,
    /// What an earlier session of this thread gave in [`AgentEvent::SessionStarted`]: pick
    /// that conversation up again. If the program no longer knows it, start a new one and
    /// say so with an [`ItemKind::Notice`].
    pub resume: Option<String>,
    /// With `resume`: do not continue that conversation, branch off it. The new conversation
    /// knows everything said there so far, and the old one is left exactly as it was (this
    /// is a side chat). The session then reports a resume token of its own. A provider that
    /// cannot branch says so in [`Capabilities::side_chat`] and is never asked to.
    ///
    /// [`Capabilities::side_chat`]: pp_protocol::api::providers::Capabilities::side_chat
    pub fork: bool,
    /// With `resume`: pick that conversation up from this place (an [`AgentEvent::Mark`] of
    /// one of its turns) instead of from its end, as a conversation of its own. It knows
    /// what was said up to there and nothing after, and the old one is left as it was. For
    /// a fork of a thread, and for going back to an earlier message. A provider that cannot
    /// says so in [`Capabilities::fork`] and is never given one.
    ///
    /// [`Capabilities::fork`]: pp_protocol::api::providers::Capabilities::fork
    pub resume_at: Option<String>,
    /// The app's permission rules for this thread (every project's and this project's). A
    /// provider that cannot take them says so in [`Capabilities::permission_rules`].
    ///
    /// [`Capabilities::permission_rules`]: pp_protocol::api::providers::Capabilities::permission_rules
    pub rules: pp_protocol::PermissionRules,
    /// The app's hooks for this thread (every project's and this project's). A provider
    /// that cannot take them says so in its capabilities.
    pub hooks: Vec<pp_protocol::Hook>,
    /// A file of tool servers (MCP, in the form agents take with `--mcp-config`) the app
    /// gives this session on top of the agent's own: today the tools for the preview. The
    /// file holds a secret of this thread's alone, so it is named, never read here.
    pub mcp_config: Option<PathBuf>,
    /// A conversation and nothing else, with a file of instructions: one of the person's own
    /// chat messages, answered in an empty folder (`pp-feed`), or the chat beside the pages of
    /// the desktop app's browser. An adapter whose program
    /// can be started without its tools, its settings and its record of the conversation
    /// does that and hands it the file; the others ignore this. Whoever starts such a
    /// session stops it at the first thing that is not talk. With an `mcp_config` too, the
    /// tools of the server [`GIVEN_TOOLS`] in it are the only ones there are, and need no yes.
    pub talk_only: Option<TalkOnly>,
    /// This session is a helper's: it does one task and is seldom come back to. An adapter
    /// whose program can be started without the person's own extras leaves out the ones not
    /// asked for here, and has the program remember for minutes where it can choose (that
    /// costs less than remembering for an hour). `None`: a conversation of the person's.
    pub helper: Option<pp_protocol::api::projects::HelperLoads>,
}

/// How a [`SessionConfig::talk_only`] session goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TalkOnly {
    /// The file with what the agent goes by, in place of its own instructions.
    pub instructions: PathBuf,
    /// The conversation goes on later: the program keeps it, and `resume` picks it up. Not
    /// kept, there is no trace of it afterwards.
    pub kept: bool,
    /// The program may search the web with its own tool.
    pub search: bool,
}

/// The [`Provider::id`] of an agent on another of the person's computers (`pp-feed`). It only
/// talks: it answers in the browser's chat and is offered nowhere else.
pub const OTHER_COMPUTER: &str = "computer";

/// What the server of tools is called that a [`SessionConfig::talk_only`] session is given.
pub const GIVEN_TOOLS: &str = "promptly";

#[derive(Debug, Clone)]
pub struct TurnInput {
    pub parts: Vec<InputPart>,
    /// The thread's settings as they are for this turn. They may differ from the session's
    /// config or from the turn before: the adapter applies the change if the program can
    /// take it mid-conversation, and otherwise restarts the program with `resume`.
    pub model: Option<String>,
    pub effort: Option<Effort>,
    pub mode: Mode,
    pub access: Access,
    /// The app's permission rules as they are for this turn.
    pub rules: pp_protocol::PermissionRules,
    /// The app's hooks as they are for this turn.
    pub hooks: Vec<pp_protocol::Hook>,
}

/// One thing on the timeline, as the provider knows it. The engine gives it its thread, its
/// turn, its place in the order and its times.
#[derive(Debug, Clone, PartialEq)]
pub struct AgentItem {
    /// Unique within the session. The engine keeps its own ids; this one is only for
    /// matching later events to this item.
    pub id: String,
    /// The `id` of the [`ItemKind::SubAgent`] item this belongs to, if any.
    pub parent_id: Option<String>,
    pub status: ItemStatus,
    pub kind: ItemKind,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AgentEvent {
    /// The conversation exists. `resume` is what to hand back in [`SessionConfig::resume`]
    /// to continue it after a restart; sent again whenever it changes.
    SessionStarted {
        resume: Option<String>,
        model: Option<String>,
    },
    /// The agent went to work without a message (something it had left running ended, or a
    /// time it had set itself came). What it does until `TurnCompleted` is a turn of its own.
    TurnStarted,
    ItemStarted {
        item: AgentItem,
    },
    /// Text to append to one field of an item that is in progress.
    ItemDelta {
        item_id: String,
        field: DeltaField,
        text: String,
    },
    /// The item as it is now, whole, while still in progress (a to-do list that changed).
    ItemUpdated {
        item: AgentItem,
    },
    ItemCompleted {
        item: AgentItem,
    },
    /// The agent needs a yes before it goes on. The turn waits for [`AgentSession::approve`].
    /// Do not also send an item for it: the engine makes the `Approval` item.
    ApprovalRequested {
        request_id: String,
        parent_id: Option<String>,
        request: ApprovalRequest,
    },
    /// The agent asks the person something. The turn waits for [`AgentSession::answer`].
    QuestionAsked {
        request_id: String,
        parent_id: Option<String>,
        questions: Vec<Question>,
    },
    /// The agent no longer needs the answer to something it asked (it gave the step up, or a
    /// hook of the person's answered first): the question is taken away.
    RequestWithdrawn {
        request_id: String,
    },
    /// A place in the conversation, sent as a turn ends, that a later session can be picked
    /// up from with [`SessionConfig::resume_at`]: everything up to here, nothing after.
    Mark {
        mark: String,
    },
    /// The latest numbers. May be sent many times in a turn; the last one stands.
    Usage(Usage),
    RateLimits(RateLimits),
    TurnCompleted {
        outcome: TurnOutcome,
    },
    /// The program has ended and the session is over. `error` says why when it was not
    /// asked to.
    Closed {
        error: Option<String>,
    },
}

/// One place an agent reads standing instructions from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemorySpot {
    pub path: PathBuf,
    pub scope: pp_protocol::api::memory::MemoryScope,
}

/// The person's home folder, when the environment says where it is.
pub fn home_dir() -> Option<PathBuf> {
    ["USERPROFILE", "HOME"]
        .iter()
        .filter_map(|name| std::env::var_os(name).map(PathBuf::from))
        .find(|p| p.is_absolute())
}

fn no_agents() -> ProviderError {
    ProviderError::Failed(
        "This agent's helper agents can't be managed from here yet. Use the agent's own program."
            .into(),
    )
}

fn no_mcp() -> ProviderError {
    ProviderError::Failed(
        "This agent's MCP servers can't be managed from here yet. Use the agent's own program."
            .into(),
    )
}

#[derive(Debug, Clone, PartialEq)]
pub enum TurnOutcome {
    Completed,
    Interrupted,
    /// In words a person can be shown.
    Failed {
        message: String,
    },
}

#[derive(Debug, Clone, thiserror::Error)]
pub enum ProviderError {
    #[error("{0}")]
    NotInstalled(String),
    #[error("{0}")]
    NotSignedIn(String),
    /// Anything else, in words a person can be shown.
    #[error("{0}")]
    Failed(String),
}

impl From<ProviderError> for ApiError {
    fn from(e: ProviderError) -> Self {
        match e {
            ProviderError::NotInstalled(m) | ProviderError::NotSignedIn(m) => {
                ApiError::new(codes::PROVIDER_UNAVAILABLE, m)
            }
            ProviderError::Failed(m) => ApiError::internal(m),
        }
    }
}

/// A [`ProviderInfo`] for a program that is not on this computer. Adapters fill in the hints.
pub fn not_installed(id: &str, name: &str) -> ProviderInfo {
    use pp_protocol::api::providers::{AuthState, AuthStatus, Capabilities};
    ProviderInfo {
        id: id.to_owned(),
        name: name.to_owned(),
        installed: false,
        version: None,
        path: None,
        auth: AuthState {
            status: AuthStatus::Unknown,
            account: None,
            plan: None,
            method: None,
        },
        models: Vec::new(),
        capabilities: Capabilities::default(),
        install_hint: None,
        sign_in_hint: None,
        problem: None,
        update: None,
    }
}
