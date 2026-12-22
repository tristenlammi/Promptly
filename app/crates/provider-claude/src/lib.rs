//! Claude Code, driven through its own command line program (`claude`), on the person's own
//! sign-in.
//!
//! The adapter starts the person's own, unmodified `claude` found on `PATH`, in the session's
//! folder, as
//!
//! ```text
//! claude -p --output-format stream-json --input-format stream-json --verbose
//!        --include-partial-messages --permission-prompt-tool stdio
//!        [--allow-dangerously-skip-permissions] --permission-mode <mode>
//!        [--model <m>] [--effort <e>] [--resume <id>] --thinking-display summarized
//! ```
//!
//! (`--allow-dangerously-skip-permissions` only when the thread has full access) and speaks
//! stream-json both ways: the person's messages and the answers to permission
//! prompts go in on standard input (never on the command line), Claude Code's messages come
//! out on standard output. Nothing here reads a credential, sets or removes an API key, or
//! uses `--bare`. An `ANTHROPIC_API_KEY` already in the environment is left alone and reported
//! by `probe` as `auth.method = "api_key"`, because Claude Code then bills that key. The variables
//! that describe a Claude Code session the app itself was started from are not passed on
//! ([`env`]).
//!
//! * [`probe`] — version, sign-in, models, slash commands, without spending anything.
//! * [`translate`] — the pure translation of Claude Code's lines into timeline events.
//! * `session` — the running program: turns, approvals, questions, interrupt, settings.
//! * [`settings`], [`diff`], [`input`], [`text`] — the small pieces.
//!
//! What was checked against the real program (2.1.332, December 2026) and what was not is in
//! the docs of each module and in `tests/fixtures/` (recorded transcripts; the hand-written
//! ones are named `synthetic-*`).

pub mod agents;
pub mod diff;
pub mod env;
pub mod input;
pub mod mcp;
pub mod probe;
mod session;
pub mod settings;
pub mod text;
pub mod translate;

use pp_protocol::api::providers::{ProviderInfo, SlashCommand};
use pp_provider::{AgentSession, EventSink, Provider, ProviderError, SessionConfig};

pub use session::{ClaudeSession, RESUME_LOST};

/// The provider with id `claude`.
#[derive(Debug, Default, Clone)]
pub struct ClaudeProvider {}

impl ClaudeProvider {
    pub fn new() -> Self {
        Self::default()
    }
}

fn find() -> Option<std::path::PathBuf> {
    pp_provider::process::find_program("claude")
}

fn program() -> Result<std::path::PathBuf, ProviderError> {
    find().ok_or_else(|| ProviderError::NotInstalled("Claude Code is not installed.".into()))
}

/// File work, off the async threads.
async fn on_files<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ProviderError> + Send + 'static,
) -> Result<T, ProviderError> {
    tokio::task::spawn_blocking(work).await.map_err(|e| {
        ProviderError::Failed(format!("The work on the helpers' files stopped: {e}"))
    })?
}

#[async_trait::async_trait]
impl Provider for ClaudeProvider {
    fn id(&self) -> &str {
        "claude"
    }

    async fn probe(&self) -> ProviderInfo {
        match find() {
            Some(path) => probe::probe(&path).await,
            None => {
                let mut info = pp_provider::not_installed("claude", "Claude Code");
                info.install_hint = Some(probe::install_hint());
                info
            }
        }
    }

    async fn usage(&self) -> Option<pp_protocol::api::providers::RateLimits> {
        // An API key is billed by use: the plan's limits say nothing of it.
        if probe::api_key_in_env() {
            return None;
        }
        probe::usage(&find()?).await
    }

    async fn commands(&self, cwd: &std::path::Path) -> Option<Vec<SlashCommand>> {
        probe::commands_in(&find()?, cwd).await
    }

    async fn mcp_list(
        &self,
        cwd: &std::path::Path,
    ) -> Result<Vec<pp_protocol::api::mcp::McpServer>, ProviderError> {
        mcp::list(&program()?, cwd).await
    }

    async fn mcp_add(
        &self,
        cwd: &std::path::Path,
        scope: pp_protocol::api::mcp::McpScope,
        name: &str,
        server: &pp_protocol::api::mcp::McpServerSpec,
    ) -> Result<(), ProviderError> {
        mcp::add(&program()?, cwd, scope, name, server).await
    }

    async fn mcp_remove(&self, cwd: &std::path::Path, name: &str) -> Result<(), ProviderError> {
        mcp::remove(&program()?, cwd, name).await
    }

    fn memory_files(&self, project: Option<&std::path::Path>) -> Vec<pp_provider::MemorySpot> {
        use pp_protocol::api::memory::MemoryScope;
        let mut out = Vec::new();
        if let Some(p) = project {
            out.push(pp_provider::MemorySpot {
                path: p.join("CLAUDE.md"),
                scope: MemoryScope::Project,
            });
            out.push(pp_provider::MemorySpot {
                path: p.join("CLAUDE.local.md"),
                scope: MemoryScope::ProjectPrivate,
            });
        }
        if let Some(dir) = agents::user_config_dir() {
            out.push(pp_provider::MemorySpot {
                path: dir.join("CLAUDE.md"),
                scope: MemoryScope::User,
            });
        }
        out
    }

    async fn agents_list(
        &self,
        project: Option<&std::path::Path>,
    ) -> Result<pp_protocol::api::agents::AgentsListResult, ProviderError> {
        let project = project.map(std::path::Path::to_path_buf);
        on_files(move || {
            Ok(agents::list(
                project.as_deref(),
                agents::user_config_dir().as_deref(),
            ))
        })
        .await
    }

    async fn agents_save(
        &self,
        project: Option<&std::path::Path>,
        scope: pp_protocol::api::agents::AgentScope,
        agent: &pp_protocol::api::agents::AgentDef,
        replaces: Option<&str>,
    ) -> Result<pp_protocol::api::agents::AgentEntry, ProviderError> {
        let project = project.map(std::path::Path::to_path_buf);
        let (agent, replaces) = (agent.clone(), replaces.map(str::to_owned));
        on_files(move || {
            agents::save(
                scope,
                project.as_deref(),
                agents::user_config_dir().as_deref(),
                &agent,
                replaces.as_deref(),
            )
        })
        .await
    }

    async fn agents_remove(
        &self,
        project: Option<&std::path::Path>,
        scope: pp_protocol::api::agents::AgentScope,
        name: &str,
    ) -> Result<(), ProviderError> {
        let project = project.map(std::path::Path::to_path_buf);
        let name = name.to_owned();
        on_files(move || {
            agents::remove(
                scope,
                project.as_deref(),
                agents::user_config_dir().as_deref(),
                &name,
            )
        })
        .await
    }

    async fn start_session(
        &self,
        config: SessionConfig,
        events: EventSink,
    ) -> Result<Box<dyn AgentSession>, ProviderError> {
        let Some(program) = find() else {
            return Err(ProviderError::NotInstalled(
                "Claude Code isn't installed on this computer. Install it, sign in, and try again."
                    .into(),
            ));
        };
        let is_dir = tokio::fs::metadata(&config.cwd)
            .await
            .map(|m| m.is_dir())
            .unwrap_or(false);
        if !is_dir {
            return Err(ProviderError::Failed(format!(
                "The folder {} isn't there, so Claude Code has nowhere to work.",
                config.cwd.display()
            )));
        }
        if probe::signed_out(&program).await {
            return Err(ProviderError::NotSignedIn(
                "You're not signed in to Claude Code. Run `claude auth login` in a terminal, then try again."
                    .into(),
            ));
        }
        let session = ClaudeSession::start(program, config, events).await?;
        Ok(Box::new(session))
    }
}
