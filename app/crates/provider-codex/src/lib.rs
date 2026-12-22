//! OpenAI Codex, driven through its own program (`codex app-server`), on the person's own
//! sign-in.
//!
//! Each session starts the person's `codex` (found on the PATH) as `codex app-server` in the
//! session's working directory and speaks the app-server's JSON-RPC over standard input and
//! output: `initialize`, then `thread/start` (or `thread/resume` with
//! [`SessionConfig::resume`], which is Codex's thread id), then one `turn/start` per message.
//! The program keeps its own sign-in; this crate never reads `~/.codex`, never sees a token
//! and sets nothing in the program's environment.
//!
//! The protocol was read from the `openai/codex` repository at commit
//! `036ccb7cae52076bf9fe145fe8d46e2784d38445` (2026-12-10): the types in
//! `codex-rs/app-server-protocol/src/protocol/{common,v1,v2/*}.rs` and the generated schema in
//! `codex-rs/app-server-protocol/schema/json/`. **This adapter has never talked to the real
//! program**: it is tested against transcripts written from those types
//! (`tests/fixtures/synthetic-*.jsonl`) replayed by a stand-in program.
//!
//! # How the app's settings reach Codex
//!
//! See [`policy`]: `Access` sets `approvalPolicy` and the sandbox on every `turn/start`;
//! `Mode::Plan` uses Codex's own plan collaboration mode with a read-only sandbox; the model
//! and effort are sent with each turn (Codex takes them mid-conversation, so nothing is
//! restarted when they change).
//!
//! # Approvals
//!
//! Codex asks with server requests (`item/commandExecution/requestApproval`,
//! `item/fileChange/requestApproval`, `item/permissions/requestApproval`); each becomes
//! `ApprovalRequested` and is answered by id when [`AgentSession::approve`] is called:
//! `Approve` is `accept`, `ApproveForThread` is `acceptForSession` (for permissions: scope
//! `session`), `Deny` is `decline`. Codex's decline carries no message, so when `Deny` has
//! one it is sent right after as steering input (`turn/steer`, "I declined that step. ..."),
//! or, if the turn has ended by then, put before the person's next message.
//! `item/tool/requestUserInput` becomes `QuestionAsked`.
//!
//! # Mapping
//!
//! Items: see [`translate::items`]. Turn completion, interrupt, usage, limits, todos: see
//! [`translate`].

pub mod policy;
pub mod probe;
pub mod rpc;
mod session;
pub mod translate;

use std::path::PathBuf;

use pp_protocol::api::providers::ProviderInfo;
use pp_provider::process::find_program;
use pp_provider::{AgentSession, EventSink, Provider, ProviderError, SessionConfig};

use crate::session::{CodexSession, Launch};

/// The provider with id `codex`.
#[derive(Debug, Default, Clone)]
pub struct CodexProvider {
    /// `None`: the person's `codex` on the PATH.
    program: Option<PathBuf>,
    env: Vec<(String, String)>,
}

impl CodexProvider {
    /// Codex as installed on this computer (`codex` on the PATH).
    pub fn new() -> Self {
        Self::default()
    }

    /// Run `program` instead of `codex` from the PATH, with `env` added to its environment.
    /// For tests, which point it at a stand-in that replays a transcript. A variable whose
    /// name looks like a credential is refused when the program is started.
    pub fn with_program(program: PathBuf, env: Vec<(String, String)>) -> Self {
        CodexProvider {
            program: Some(program),
            env,
        }
    }

    fn launch(&self) -> Option<Launch> {
        let program = match &self.program {
            Some(p) => p.clone(),
            None => find_program("codex")?,
        };
        Some(Launch {
            program,
            env: self.env.clone(),
        })
    }
}

#[async_trait::async_trait]
impl Provider for CodexProvider {
    fn id(&self) -> &str {
        "codex"
    }

    fn memory_files(&self, project: Option<&std::path::Path>) -> Vec<pp_provider::MemorySpot> {
        use pp_protocol::api::memory::MemoryScope;
        let mut out = Vec::new();
        if let Some(p) = project {
            out.push(pp_provider::MemorySpot {
                path: p.join("AGENTS.md"),
                scope: MemoryScope::Project,
            });
        }
        // Codex keeps its own folder at CODEX_HOME, else ~/.codex.
        let home = std::env::var_os("CODEX_HOME")
            .map(std::path::PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| pp_provider::home_dir().map(|h| h.join(".codex")));
        if let Some(dir) = home {
            out.push(pp_provider::MemorySpot {
                path: dir.join("AGENTS.md"),
                scope: MemoryScope::User,
            });
        }
        out
    }

    async fn probe(&self) -> ProviderInfo {
        probe::probe(self.launch()).await
    }

    async fn start_session(
        &self,
        config: SessionConfig,
        events: EventSink,
    ) -> Result<Box<dyn AgentSession>, ProviderError> {
        let Some(launch) = self.launch() else {
            return Err(ProviderError::NotInstalled(
                "Codex isn't installed. Install it with `npm install -g @openai/codex`, then sign in with `codex login`."
                    .into(),
            ));
        };
        let session = CodexSession::start(&launch, config, events).await?;
        Ok(Box::new(session))
    }
}

#[cfg(test)]
mod replay_tests;
