//! A scripted agent that needs no program and no sign-in: for the engine's and the app's
//! end-to-end tests, for building the UI, for people trying the app, and as the reference for
//! how a provider behaves (every rule in `pp_provider`'s docs is kept here).
//!
//! [`FakeProvider::new`] goes at the pace of a real agent (short pauses between steps and
//! between pieces of text). [`FakeProvider::instant`] has no pauses, for tests. Both do exactly
//! the same things in the same order: nothing is random, the same message always gets the
//! same answer. Item ids are `item-1`, `item-2`, ... and request ids `req-N`.
//!
//! # What a turn does
//!
//! The words of the person's message choose what happens. Words are found anywhere in the
//! message, in any letters, and several can be used at once. The steps always run in the
//! order of this table, whatever the order of the words.
//!
//! | Word | What the turn does |
//! |---|---|
//! | *(none of these)* | A little reasoning, then a streamed markdown answer with a list and a code block, then usage. |
//! | `read` | A `FileRead` item (the files @-mentioned in the message, else the file name in the message, else `README.md` and `src/main.rs`). Nothing is read from disk. |
//! | `search` | A `Search` item with a summary. A "quoted" word in the message is what it searches for. |
//! | `web` | A `Web` item (query, url, summary). |
//! | `tool` | A `Tool` item with streamed output. |
//! | `mcp` | A `Tool` item from the MCP server `fake-docs`. |
//! | `given-tool` | **Really calls** the first tool of the first server in `SessionConfig::mcp_config` (over HTTP on this computer, with the `"quoted"` word as `query`), and says what came back. |
//! | `[[use:NAME {"json": "input"}]]` | The same for the tool with that name, with that input. Several are used one after the other, and the turn does nothing else. |
//! | `todos` | A `Todos` list that updates step by step (`ItemUpdated`), then completes. |
//! | `subagent` | A `SubAgent` item whose children (a search, a read, a message) carry its id as `parent_id`. |
//! | `ask` | A question with two options (`QuestionAsked`); the turn waits for `answer`, and the answer is echoed in the reply. |
//! | `plan`, or the thread is in plan mode | A `Plan` item, then an approval to leave plan mode (`ApprovalRequest::Plan`). **No file is changed and no command run before it is approved**; when it is denied, the changes asked for are skipped and the reply says so. |
//! | `write` | **Really writes** a small file inside the session's `cwd` and reports a `FileChange` with a real unified diff and counts. The file is the first file name in the message (`write notes.txt`, `write src/hello.rs`), else `fake-notes.md`. An existing file is replaced. A name that is absolute, has `..`, passes through a link that leaves the folder, or lies in `.git` is refused and the reply says so. |
//! | `edit` | **Really edits** that file: marks its first line ` [edited]` and adds a line at the end (creates it if it does not exist). A `Modified` (or `Added`) `FileChange` with the real diff. |
//! | `run` | A `Command` item with streamed output and exit code 0. The command shown is the first `backticked` text of the message, else `npm test`. **Nothing is executed.** |
//! | `fail-command` | The same, exit code 1, the item `Failed`. |
//! | `approve` | Asks for approval before every file change and command, whatever the access setting. |
//! | `withdraw` | Asks for approval of a command and takes the request back a moment later (`RequestWithdrawn`). |
//! | `slow` | About 30 seconds: a command streaming output for ~10 s, then a long answer streamed for ~20 s. With [`FakeProvider::instant`] it does not wait in steps: it starts the command and then waits, up to 30 s, to be interrupted. For interrupt tests. |
//! | `long` | A very long answer (about 170 KB of markdown) for scroll performance. |
//! | `limits` | Also sends `AgentEvent::RateLimits` (a 5-hour window and a weekly one). `week-25` makes the weekly one stand at 25%. |
//! | `error` | The turn fails: a short message, then `TurnCompleted` with `Failed`. The session stays usable. |
//! | `crash` | The session dies mid-turn: a message cut short, `TurnCompleted` with `Failed`, then `Closed` with an error. Later turns are refused. |
//!
//! A message can also script its own answer: `[[if:NEEDLE=>REPLY]]` anywhere in it makes the
//! turn answer REPLY and do nothing else, when the rest of the message holds NEEDLE.
//!
//! Every turn ends with usage (`AgentEvent::Usage`) unless it failed or was interrupted, and
//! with exactly one `TurnCompleted`.
//!
//! # Asking before acting
//!
//! Following the access setting of the turn: `Supervised` asks before every file change and
//! every command, `AutoEdit` asks before commands only, `FullAccess` never asks; the word
//! `approve` asks regardless. The request carries the real diff or the command. `Approve`
//! goes ahead; `ApproveForThread` goes ahead and stops asking about that kind of step for the
//! rest of the session; `Deny` makes no change, the item is shown `Cancelled`, and the reply
//! says what the person refused (and why, if they said).
//!
//! # Interrupt, close, resume
//!
//! * `interrupt` at any moment, a pause or a wait for an approval or an answer included, ends
//!   the turn: every item in progress is completed `Cancelled` and the turn completes with
//!   `Interrupted`. With no turn running it does nothing.
//! * `close` interrupts a running turn the same way, then sends `Closed` and nothing after.
//!   Dropping the session stops its work and sends nothing.
//! * The session's `SessionStarted` carries a resume token; a new one is sent after every
//!   turn. A session started with a token this provider gave remembers how many turns that
//!   was and says so in its first answer. A token it does not know starts fresh, with a
//!   `Notice` item in the first turn. The token holds the count itself, so it works across
//!   `FakeProvider` instances and restarts.
//!
//! A turn's `model` is remembered; when it differs from the one before, a `Notice` says so.
//!
//! # Files
//!
//! The only thing the fake touches on disk is the files `write` and `edit` name, inside
//! `SessionConfig::cwd`.

mod diff;
mod directives;
mod files;
mod given;
mod runner;
mod session;
mod steps;
mod text;

use std::collections::HashMap;
use std::sync::Arc;

use pp_protocol::api::providers::{
    AuthState, AuthStatus, Capabilities, CommandKind, ModelInfo, ProviderInfo, SlashCommand,
};
use pp_protocol::Effort;
use pp_provider::{AgentEvent, AgentSession, EventSink, Provider, ProviderError, SessionConfig};

use crate::runner::{Inner, Pace, State};
use crate::session::{parse_resume_token, resume_token, FakeSession};

/// The provider with id `fake`. See the crate docs for what it does.
#[derive(Debug, Clone)]
pub struct FakeProvider {
    pace: Pace,
    /// The servers "added" to it, for as long as the app runs.
    mcp: std::sync::Arc<std::sync::Mutex<Vec<pp_protocol::api::mcp::McpServer>>>,
}

impl Default for FakeProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl FakeProvider {
    /// At the pace of a real agent.
    pub fn new() -> Self {
        FakeProvider {
            pace: Pace::Realistic,
            mcp: Default::default(),
        }
    }

    /// With no pauses, for tests.
    pub fn instant() -> Self {
        FakeProvider {
            pace: Pace::Instant,
            mcp: Default::default(),
        }
    }
}

#[async_trait::async_trait]
impl Provider for FakeProvider {
    fn id(&self) -> &str {
        "fake"
    }

    fn memory_files(&self, project: Option<&std::path::Path>) -> Vec<pp_provider::MemorySpot> {
        project
            .map(|p| pp_provider::MemorySpot {
                path: p.join("AGENTS.md"),
                scope: pp_protocol::api::memory::MemoryScope::Project,
            })
            .into_iter()
            .collect()
    }

    async fn probe(&self) -> ProviderInfo {
        ProviderInfo {
            id: "fake".into(),
            name: "Fake agent".into(),
            installed: true,
            version: Some("1.0.0".into()),
            path: None,
            auth: AuthState {
                status: AuthStatus::SignedIn,
                account: Some("Fake account".into()),
                plan: Some("Demo".into()),
                method: Some("subscription".into()),
            },
            models: vec![
                ModelInfo {
                    id: "fake-fast".into(),
                    name: "Fake Fast".into(),
                    description: Some("Quick answers.".into()),
                    is_default: false,
                    efforts: vec![Effort::Low, Effort::Medium],
                    default_effort: Some(Effort::Low),
                    images: true,
                },
                ModelInfo {
                    id: "fake-smart".into(),
                    name: "Fake Smart".into(),
                    description: Some("Thinks harder.".into()),
                    is_default: true,
                    efforts: vec![Effort::Low, Effort::Medium, Effort::High, Effort::Max],
                    default_effort: Some(Effort::High),
                    images: true,
                },
            ],
            capabilities: Capabilities {
                plan_mode: true,
                approvals: true,
                questions: true,
                images: true,
                resume: true,
                interrupt: true,
                slash_commands: vec![
                    SlashCommand {
                        name: "compact".into(),
                        description: Some("Summarise the conversation so far.".into()),
                        argument_hint: None,
                        kind: Some(CommandKind::Command),
                        source: None,
                    },
                    SlashCommand {
                        name: "review".into(),
                        description: Some("Review the changes made.".into()),
                        argument_hint: None,
                        kind: Some(CommandKind::Command),
                        source: None,
                    },
                    SlashCommand {
                        name: "tidy".into(),
                        description: Some("Say which file is the longest.".into()),
                        argument_hint: Some("[folder]".into()),
                        kind: Some(CommandKind::Skill),
                        source: Some("project".into()),
                    },
                    SlashCommand {
                        name: "goal".into(),
                        description: Some(
                            "Set a goal: keep working until the condition is met.".into(),
                        ),
                        argument_hint: Some("<condition> | clear".into()),
                        kind: Some(CommandKind::Command),
                        source: None,
                    },
                    SlashCommand {
                        name: "init".into(),
                        description: Some("Write a notes file about this project.".into()),
                        argument_hint: None,
                        kind: Some(CommandKind::Command),
                        source: None,
                    },
                ],
                mcp: true,
                sub_agents: true,
                side_chat: true,
                goals: true,
                mcp_settings: true,
                fork: true,
                permission_rules: true,
                agent_preview: true,
                custom_agents: false,
                team_lead: true,
                hooks: false,
                steer: false,
            },
            install_hint: None,
            sign_in_hint: None,
            problem: None,
            update: None,
        }
    }

    async fn mcp_list(
        &self,
        _cwd: &std::path::Path,
    ) -> Result<Vec<pp_protocol::api::mcp::McpServer>, ProviderError> {
        Ok(self.mcp.lock().unwrap_or_else(|e| e.into_inner()).clone())
    }

    /// Kept in memory: the name and where it points, never what it signs in with.
    async fn mcp_add(
        &self,
        _cwd: &std::path::Path,
        _scope: pp_protocol::api::mcp::McpScope,
        name: &str,
        server: &pp_protocol::api::mcp::McpServerSpec,
    ) -> Result<(), ProviderError> {
        use pp_protocol::api::mcp::{McpOrigin, McpServer, McpServerSpec, McpStatus};
        let mut all = self.mcp.lock().unwrap_or_else(|e| e.into_inner());
        if all.iter().any(|s| s.name == name) {
            return Err(ProviderError::Failed(format!(
                "A server named {name} is already there."
            )));
        }
        let (target, transport) = match server {
            McpServerSpec::Stdio { command, args, .. } => (
                std::iter::once(command.clone())
                    .chain(args.iter().cloned())
                    .collect::<Vec<_>>()
                    .join(" "),
                "stdio",
            ),
            McpServerSpec::Http { url, .. } => (url.clone(), "http"),
            McpServerSpec::Sse { url, .. } => (url.clone(), "sse"),
        };
        all.push(McpServer {
            name: name.to_owned(),
            target,
            transport: Some(transport.to_owned()),
            status: McpStatus::Connected,
            status_text: "Connected".into(),
            origin: McpOrigin::Own,
        });
        Ok(())
    }

    async fn mcp_remove(&self, _cwd: &std::path::Path, name: &str) -> Result<(), ProviderError> {
        let mut all = self.mcp.lock().unwrap_or_else(|e| e.into_inner());
        let before = all.len();
        all.retain(|s| s.name != name);
        if all.len() == before {
            return Err(ProviderError::Failed(format!("No server is named {name}.")));
        }
        Ok(())
    }

    async fn start_session(
        &self,
        config: SessionConfig,
        events: EventSink,
    ) -> Result<Box<dyn AgentSession>, ProviderError> {
        let is_dir = tokio::fs::metadata(&config.cwd)
            .await
            .map(|m| m.is_dir())
            .unwrap_or(false);
        if !is_dir {
            return Err(ProviderError::Failed(format!(
                "The folder {} isn't there, so the fake agent has nowhere to work.",
                config.cwd.display()
            )));
        }

        // Picked up from an earlier place: that place says how many turns are remembered.
        let from = config
            .resume_at
            .as_deref()
            .filter(|_| config.resume.is_some())
            .or(config.resume.as_deref());
        let (resumed, unknown) = match from {
            None => (None, false),
            Some(token) => match parse_resume_token(token) {
                Some(turns) => (Some(turns), false),
                None => (None, true),
            },
        };
        let turns_done = resumed.unwrap_or(0);
        let model = config
            .model
            .clone()
            .or_else(|| Some("fake-smart".to_owned()));

        let state = State {
            model: model.clone(),
            running: None,
            closed: false,
            turns_done,
            resumed_turns: resumed,
            forked: config.fork && resumed.is_some(),
            goal: None,
            unknown_resume: unknown,
            pending: HashMap::new(),
            auto_files: false,
            auto_commands: false,
            handle: None,
        };
        let inner = Arc::new(Inner::new(
            events,
            self.pace,
            config.cwd,
            config.mcp_config,
            state,
        ));
        inner.emit(AgentEvent::SessionStarted {
            resume: Some(resume_token(turns_done)),
            model,
        });
        Ok(Box::new(FakeSession::new(inner)))
    }
}
