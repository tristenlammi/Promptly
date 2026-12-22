//! Any agent that speaks the Agent Client Protocol (ACP) over its standard input and output:
//! Antigravity CLI, OpenCode, GitHub Copilot CLI and others. One client, one small description
//! per agent ([`AcpAgent`]).
//!
//! Written from the ACP specification, protocol version 1 (schema 1.37.0, repository
//! `agentclientprotocol/agent-client-protocol` at commit `e77d2c92`, 2026-12-09). It has
//! been tested against transcripts written from that specification and against a scripted
//! fake agent (`src/bin/pp-fake-acp.rs`). Of the real agents only Antigravity CLI has been run
//! (see `tests/real_agents.rs`).
//!
//! # How a session runs
//!
//! * The person's own program is found on the PATH and started with the arguments that put
//!   it in ACP mode, in `SessionConfig::cwd`, with no environment added (no keys).
//! * `initialize` advertises **no** client file system, **no** terminal and no terminal
//!   sign-in: the agent uses its own tools on disk. An `fs/*` or `terminal/*` request that
//!   comes anyway is answered "method not found" (an agent's [`AcpAgent::client_fs`]
//!   switch turns the file system on, inside the session's folder only).
//! * `session/new` with the folder and no MCP servers. With `SessionConfig::resume`:
//!   `session/resume` when the agent offers it (no history replay), else `session/load`
//!   (the history the agent replays is swallowed), else a new session and a notice. An
//!   "authentication required" error is [`ProviderError::NotSignedIn`] with the command
//!   the person runs in a terminal; the agent's own `authMethods` are never run.
//! * A turn is one `session/prompt`; its `stopReason` ends the turn. See [`translate`] for
//!   how updates become timeline items.
//! * Approvals: `session/request_permission` becomes `ApprovalRequested`; the decision picks
//!   the agent's option by kind. **A denial's message cannot be carried by ACP**: it is kept
//!   and sent at the start of the person's next message.
//! * `interrupt` sends `session/cancel`, answers every waiting permission request
//!   `cancelled`, and waits for the prompt's answer; if the agent has not answered within
//!   10 seconds the turn is ended here as interrupted.
//! * Mode and access map to the agent's own session modes through [`ModeTable`]; with no
//!   match, the agent's default stays and one notice per session says so. Model and effort
//!   are set through the session's config options when offered, else silently left.
//!
//! # Models in `probe`
//!
//! ACP agents report their models and modes per session, not up front. `probe` returns what
//! the last session of this provider reported (kept in memory by the provider), and an
//! empty list before any session has run.

mod agents;
mod conn;
pub mod diff;
mod fsproxy;
pub mod jsonrpc;
mod probe;
mod session;
pub mod settings;
pub mod tool;
pub mod translate;
mod usage;
pub mod wire;

use std::sync::{Arc, Mutex};

use pp_protocol::api::providers::{ModelInfo, ProviderInfo, SlashCommand};
use pp_provider::process::find_program;
use pp_provider::{AgentSession, EventSink, Provider, ProviderError, SessionConfig};

pub use agents::{known_agents, AcpAgent, ModeTable};

/// Where what each agent reported is kept between runs of the app. Set once at start.
static CACHE_DIR: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

/// Keep what agents report of themselves (their models, their commands) in `dir`, so that
/// it is known the next time the app starts, before any conversation.
pub fn set_cache_dir(dir: &std::path::Path) {
    let _ = CACHE_DIR.set(dir.join("agent-cache"));
}

/// What the sessions of one agent reported, for `probe`.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct AgentCache {
    pub models: Vec<ModelInfo>,
    pub commands: Vec<SlashCommand>,
    /// Whether the agent offered a plan mode; `None` before any session.
    pub plan_mode: Option<bool>,
    /// What was kept on disk has been read.
    #[serde(skip)]
    pub loaded: bool,
    /// The agent is being asked for its models, or gave them in this run of the app.
    #[serde(skip)]
    pub asked: bool,
    /// It would not open a conversation with the sign-in it has. Kept, so that the next start
    /// of the app does not show it as ready first.
    #[serde(default)]
    pub refused: bool,
}

static LEARNED: tokio::sync::Notify = tokio::sync::Notify::const_new();

/// Waits until an agent told something of itself after the look at it was over (its models,
/// or that it wants another sign-in): then it is worth looking again.
pub async fn learned() {
    LEARNED.notified().await;
}

impl AgentCache {
    fn file(agent_id: &str) -> Option<std::path::PathBuf> {
        Some(CACHE_DIR.get()?.join(format!("{agent_id}.json")))
    }

    /// Take what was kept on disk, once, where nothing newer is known.
    pub(crate) fn load(&mut self, agent_id: &str) {
        if self.loaded {
            return;
        }
        self.loaded = true;
        let Some(kept) = Self::file(agent_id)
            .and_then(|f| std::fs::read(f).ok())
            .and_then(|b| serde_json::from_slice::<AgentCache>(&b).ok())
        else {
            return;
        };
        if self.models.is_empty() {
            self.models = kept.models;
        }
        if self.commands.is_empty() {
            self.commands = kept.commands;
        }
        if self.plan_mode.is_none() {
            self.plan_mode = kept.plan_mode;
        }
        self.refused = kept.refused;
    }

    pub(crate) fn save(&self, agent_id: &str) {
        let Some(file) = Self::file(agent_id) else {
            return;
        };
        if let Some(dir) = file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(bytes) = serde_json::to_vec(self) {
            let _ = std::fs::write(file, bytes);
        }
    }
}

#[derive(Debug, Clone)]
pub struct AcpProvider {
    agent: AcpAgent,
    cache: Arc<Mutex<AgentCache>>,
}

impl AcpProvider {
    pub fn new(agent: AcpAgent) -> Self {
        Self {
            agent,
            cache: Arc::new(Mutex::new(AgentCache::default())),
        }
    }

    pub fn agent(&self) -> &AcpAgent {
        &self.agent
    }
}

#[async_trait::async_trait]
impl Provider for AcpProvider {
    fn id(&self) -> &str {
        self.agent.id
    }

    fn memory_files(&self, project: Option<&std::path::Path>) -> Vec<pp_provider::MemorySpot> {
        project
            .map(|p| pp_provider::MemorySpot {
                path: p.join(self.agent.instructions_file),
                scope: pp_protocol::api::memory::MemoryScope::Project,
            })
            .into_iter()
            .collect()
    }

    async fn probe(&self) -> ProviderInfo {
        probe::probe(&self.agent, &self.cache).await
    }

    async fn usage(&self) -> Option<pp_protocol::api::providers::RateLimits> {
        self.agent.usage_args?;
        usage::usage(&self.agent, &find_program(self.agent.program)?).await
    }

    async fn start_session(
        &self,
        config: SessionConfig,
        events: EventSink,
    ) -> Result<Box<dyn AgentSession>, ProviderError> {
        let Some(program) = find_program(self.agent.program) else {
            return Err(ProviderError::NotInstalled(self.agent.install_hint().text));
        };
        let session = session::AcpSession::start(
            self.agent.clone(),
            program,
            config,
            events,
            self.cache.clone(),
        )
        .await?;
        Ok(Box::new(session))
    }
}
