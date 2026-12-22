//! The project's setup command as the first turn of a new worktree: one `Command` item whose
//! output streams, then a turn that completes whatever the command's exit code (a failure is
//! shown, with a notice, and the thread is still usable). Messages sent meanwhile wait.

use std::path::PathBuf;

use pp_protocol::api::threads::ThreadStatus;
use pp_protocol::timeline::{DeltaField, ItemKind, ItemStatus, Turn, TurnStatus};
use pp_provider::AgentItem;

use super::Actor;
use crate::setup::{self, SetupEvent};
use crate::timeline::TurnState;
use crate::util::{new_id, now_ms, safe_file_name};

/// The setup command's item, by the id the actor's item map knows it under.
const SETUP_ITEM: &str = "setup-command";

impl Actor {
    pub(super) async fn begin_setup(&mut self, command: String) {
        if self.turn.is_some() {
            tracing::warn!(
                "thread {}: a setup command came while a turn runs; left out",
                self.thread_id
            );
            return;
        }
        let thread = match self.engine.thread(&self.thread_id).await {
            Ok(t) => t,
            Err(e) => {
                tracing::warn!("thread {}: setup not run: {e}", self.thread_id);
                return;
            }
        };
        let workspace = PathBuf::from(&thread.workspace.path);
        self.busy = Some(self.engine.busy.mark(&self.thread_id, &workspace).await);
        let turn = Turn {
            id: new_id(),
            thread_id: self.thread_id.clone(),
            status: TurnStatus::Running,
            started_at: now_ms(),
            completed_at: None,
            checkpoint_before: None,
            checkpoint_after: None,
            usage: None,
            error: None,
        };
        if let Err(e) = self.engine.store.insert_turn(&turn).await {
            self.busy = None;
            tracing::error!("thread {}: setup turn not stored: {e}", self.thread_id);
            return;
        }
        let mut state = TurnState::new(turn, workspace.clone());
        state.setup = true;
        self.emit_turn(&state.turn);
        self.turn = Some(state);
        self.set_thread(|t| t.status = ThreadStatus::Running).await;
        self.item_changed(
            AgentItem {
                id: SETUP_ITEM.into(),
                parent_id: None,
                status: ItemStatus::InProgress,
                kind: ItemKind::Command {
                    command: command.clone(),
                    cwd: Some(thread.workspace.path.clone()),
                    output: String::new(),
                    exit_code: None,
                    duration_ms: None,
                },
            },
            false,
        )
        .await;
        let started = setup::start(
            &workspace,
            &command,
            self.engine.tuning.setup_limit,
            &self.engine.data_dir.join("setup"),
            &safe_file_name(&self.thread_id),
        )
        .await;
        match started {
            Ok(run) => self.setup = Some(run),
            Err(why) => self.setup_done(None, 0, Some(why)).await,
        }
    }

    pub(super) async fn on_setup(&mut self, event: SetupEvent) {
        match event {
            SetupEvent::Output(text) => self.item_delta(SETUP_ITEM, DeltaField::Output, text).await,
            SetupEvent::Done {
                exit_code,
                duration_ms,
                problem,
            } => {
                self.setup = None;
                self.setup_done(exit_code, duration_ms, problem).await;
            }
        }
    }

    async fn setup_done(
        &mut self,
        exit_code: Option<i32>,
        duration_ms: u64,
        problem: Option<String>,
    ) {
        let kind = self
            .turn
            .as_ref()
            .and_then(|s| s.open.get(SETUP_ITEM))
            .map(|o| o.item.kind.clone());
        let ok = exit_code == Some(0) && problem.is_none();
        if let Some(ItemKind::Command {
            command,
            cwd,
            mut output,
            ..
        }) = kind
        {
            if let Some(p) = &problem {
                output.push_str(p);
                output.push('\n');
            }
            self.item_changed(
                AgentItem {
                    id: SETUP_ITEM.into(),
                    parent_id: None,
                    status: if ok {
                        ItemStatus::Completed
                    } else {
                        ItemStatus::Failed
                    },
                    kind: ItemKind::Command {
                        command,
                        cwd,
                        output,
                        exit_code,
                        duration_ms: Some(duration_ms),
                    },
                },
                true,
            )
            .await;
        }
        if !ok {
            let text = match (problem, exit_code) {
                (Some(p), _) => format!(
                    "The project's setup command did not finish. {p} The thread can be used anyway."
                ),
                (None, Some(code)) => format!(
                    "The project's setup command failed (exit code {code}). The thread can be \
                     used anyway; the output above may say what went wrong."
                ),
                (None, None) => "The project's setup command was stopped before it finished. \
                                 The thread can be used anyway."
                    .to_owned(),
            };
            self.notice(text).await;
        }
        self.finish(TurnStatus::Completed, None).await;
    }
}
