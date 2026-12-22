//! A task the person hands straight to one of the team's helpers (`@gem summarise this`):
//! a turn of the thread that the thread's own agent takes no part in. It holds the person's
//! message and one `delegate` tool item, exactly as if the agent had handed the task over,
//! so the timeline shows the helper's run the same way.
//!
//! The thread's agent was not there, so it is told at its next turn: a note of what was
//! asked and what the helper answered goes in front of the person's next message to it.
//! The note is kept with the thread, so it is still told after the app has been restarted.

use std::path::PathBuf;

use pp_protocol::api::threads::ThreadStatus;
use pp_protocol::timeline::{InputPart, ItemKind, ItemStatus, Turn, TurnStatus};
use pp_provider::AgentItem;
use serde_json::json;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

use super::{Actor, Reply, StartAnswer};
use crate::timeline::TurnState;
use crate::util::{clip, now_ms, preview_from, text_of};

/// The helper's item, by the id the actor's item map knows it under.
const DIRECT_ITEM: &str = "direct-helper";
/// The most of a helper's answer the thread's agent is told afterwards.
const TOLD_LIMIT: usize = 6_000;
/// The most notes kept for the thread's agent.
pub(super) const TOLD_KEPT: usize = 8;

/// A helper working on a task the person handed it.
pub(super) struct DirectRun {
    /// Dropping the run ends the wait, which stops the helper.
    task: JoinHandle<()>,
    pub done: oneshot::Receiver<Result<String, String>>,
    helper: String,
    asked: String,
}

impl Drop for DirectRun {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub(super) async fn next_direct(run: &mut Option<DirectRun>) -> Result<String, String> {
    match run {
        Some(r) => (&mut r.done)
            .await
            .unwrap_or_else(|_| Err("The helper's run ended without an answer.".into())),
        None => std::future::pending().await,
    }
}

impl Actor {
    pub(super) async fn begin_direct(
        &mut self,
        turn_id: String,
        helper: String,
        task: String,
        input: Vec<InputPart>,
        reply: Option<Reply<StartAnswer>>,
    ) {
        let engine = self.engine.clone();
        let thread = match engine.thread(&self.thread_id).await {
            Ok(t) => t,
            Err(e) => {
                if let Some(reply) = reply {
                    let _ = reply.send(Err(e));
                }
                return;
            }
        };
        let workspace = PathBuf::from(&thread.workspace.path);
        self.busy = Some(engine.busy.mark(&self.thread_id, &workspace).await);
        let turn = Turn {
            id: turn_id.clone(),
            thread_id: self.thread_id.clone(),
            status: TurnStatus::Running,
            started_at: now_ms(),
            completed_at: None,
            checkpoint_before: None,
            checkpoint_after: None,
            usage: None,
            error: None,
        };
        if let Err(e) = engine.store.insert_turn(&turn).await {
            self.busy = None;
            if let Some(reply) = reply {
                let _ = reply.send(Err(e.into()));
            }
            return;
        }
        let mut state = TurnState::new(turn, workspace.clone());
        state.direct = true;
        let message = state.own_item(
            ItemStatus::Completed,
            None,
            ItemKind::UserMessage {
                parts: input.clone(),
            },
        );
        self.emit_turn(&state.turn);
        self.turn = Some(state);
        self.store_new_item(message).await;
        let preview = preview_from(&text_of(&input));
        self.set_thread(move |t| {
            t.status = ThreadStatus::Running;
            if preview.is_some() {
                t.preview = preview;
            }
        })
        .await;
        if let Some(reply) = reply {
            let _ = reply.send(Ok(StartAnswer {
                turn_id,
                queued: false,
                steered: false,
            }));
        }
        // The helper may change files: a saved point before it, as before any turn.
        if self.saved_point_before(&workspace).await {
            self.finish(TurnStatus::Interrupted, None).await;
            return;
        }
        let args = json!({"helper": helper, "task": task});
        self.item_changed(
            AgentItem {
                id: DIRECT_ITEM.into(),
                parent_id: None,
                status: ItemStatus::InProgress,
                kind: tool(&args, None),
            },
            false,
        )
        .await;
        let (tx, done) = oneshot::channel();
        let parent = self.thread_id.clone();
        let task_handle = tokio::spawn(async move {
            let result =
                crate::team::delegate(&engine, &parent, &args, crate::team::DIRECT_WAIT).await;
            let _ = tx.send(result);
        });
        self.direct = Some(DirectRun {
            task: task_handle,
            done,
            helper,
            asked: task,
        });
    }

    pub(super) async fn on_direct(&mut self, result: Result<String, String>) {
        let Some(run) = self.direct.take() else {
            return;
        };
        let (text, ok) = match &result {
            Ok(t) => (t.clone(), true),
            Err(t) => (t.clone(), false),
        };
        let args = json!({"helper": run.helper, "task": run.asked});
        self.item_changed(
            AgentItem {
                id: DIRECT_ITEM.into(),
                parent_id: None,
                status: if ok {
                    ItemStatus::Completed
                } else {
                    ItemStatus::Failed
                },
                kind: tool(&args, Some(text.clone())),
            },
            true,
        )
        .await;
        self.tell_agent_later(&run.helper, &run.asked, &text, ok)
            .await;
        self.finish(TurnStatus::Completed, None).await;
    }

    /// The person stopped a helper they had handed a task: the helper is stopped with the
    /// wait for it.
    pub(super) async fn stop_direct(&mut self) {
        if let Some(run) = self.direct.take() {
            self.tell_agent_later(
                &run.helper,
                &run.asked,
                "(The person stopped the helper before it answered.)",
                false,
            )
            .await;
        }
        self.finish(TurnStatus::Interrupted, None).await;
    }

    async fn tell_agent_later(&mut self, helper: &str, asked: &str, answer: &str, ok: bool) {
        // The answer comes with its notes (the run's id for a follow-up, the branch of a copy
        // of the helper's own): the agent needs them as much as if it had called the tool.
        let note = format!(
            "[For your information: while you were not working, the person handed a task straight to the team's helper \"{helper}\".\nThe task: {}\n{}: {}]",
            clip(asked, TOLD_LIMIT),
            if ok { "The helper answered" } else { "It did not finish" },
            clip(answer, TOLD_LIMIT),
        );
        self.tell_later(note).await;
    }

    /// Keep a note for the thread's agent.
    pub(super) async fn tell_later(&mut self, note: String) {
        add_note(&mut self.told, note);
        self.keep_told().await;
    }

    pub(super) async fn keep_told(&self) {
        if let Err(e) = self
            .engine
            .store
            .set_told(&self.thread_id, &self.told)
            .await
        {
            tracing::error!(
                "thread {}: the note for its agent was not kept: {e}",
                self.thread_id
            );
        }
    }

    /// What the thread's agent is to be told with the person's next message: the helpers'
    /// work it was not there for. Taken, so it is told once.
    pub(super) async fn take_told(&mut self) -> Vec<String> {
        let notes = std::mem::take(&mut self.told);
        if !notes.is_empty() {
            self.keep_told().await;
        }
        notes
    }

    /// The agent did not take the message the notes were in: they are told with the next.
    pub(super) async fn untold(&mut self, mut notes: Vec<String>) {
        if notes.is_empty() {
            return;
        }
        notes.append(&mut self.told);
        self.told = notes;
        self.keep_told().await;
    }
}

const SHORTENED: &str = "[Earlier news, shortened by the app to make room:]";
/// The most the shortened notes come to together.
const SHORTENED_LIMIT: usize = 40_000;

/// Add a note to those kept. Past [`TOLD_KEPT`] the oldest are shortened and put together,
/// never dropped: each may be the only word its agent gets of a helper's work. The start of
/// a note says who and what, its end the run to go on with.
fn add_note(notes: &mut Vec<String>, note: String) {
    let short = |text: &str| {
        let all: Vec<char> = text.chars().collect();
        if all.len() <= 2_200 {
            return text.to_owned();
        }
        let part = |c: &[char]| c.iter().collect::<String>();
        format!(
            "{} [...] {}",
            part(&all[..800]),
            part(&all[all.len() - 1_300..])
        )
    };
    notes.push(note);
    while notes.len() > TOLD_KEPT {
        let second = notes.remove(1);
        let first = &mut notes[0];
        if !first.starts_with(SHORTENED) {
            *first = format!("{SHORTENED}\n\n{}", short(first));
        }
        *first = clip(&format!("{first}\n\n{}", short(&second)), SHORTENED_LIMIT);
    }
}

fn tool(args: &serde_json::Value, output: Option<String>) -> ItemKind {
    ItemKind::Tool {
        name: "delegate".into(),
        server: Some(crate::team::SERVER_NAME.into()),
        title: None,
        input: args.clone(),
        output,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn news_beyond_what_is_kept_is_shortened_and_never_dropped() {
        let mut notes = Vec::new();
        for n in 0..14 {
            add_note(
                &mut notes,
                format!("Helper {n} has finished. {} run-{n}", "x".repeat(9_000)),
            );
        }
        assert_eq!(notes.len(), TOLD_KEPT);
        let all = notes.join("\n");
        for n in 0..14 {
            assert!(all.contains(&format!("Helper {n} has")), "{n}");
            assert!(all.contains(&format!("run-{n}")), "{n}");
        }
        assert!(notes[7].ends_with("run-13") && notes[7].len() > 9_000);
    }
}
