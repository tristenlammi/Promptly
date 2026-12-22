//! Messages that wait: queued behind the running turn, held since the app last stopped, taken
//! back; and steering, a message handed into the running turn.
//!
//! What waits is kept in the store first and in the actor second, so a waiting message is
//! never lost and never started twice. Every change is told to the UI as `thread.queued`.

use std::time::Instant;

use pp_protocol::timeline::{InputPart, ItemKind, ItemStatus};
use pp_protocol::ApiError;
use pp_provider::TurnInput;
use pp_store::QueuedTurn;
use tokio::time::timeout;

use super::{Actor, StartAnswer};
use crate::util::now_ms;

fn not_waiting() -> ApiError {
    ApiError::conflict("That message isn't waiting any more: it has started, or was taken back.")
}

/// What the timeline says a turn the app began to make room is.
pub(super) const COMPACT_NOTICE: &str =
    "The conversation was getting long, so it is being compacted to make room.";
/// What the agent is sent for it. What was decided is in the project's map already.
const COMPACT_COMMAND: &str = "/compact Keep what the person is trying to get done and every standing instruction of theirs, the current plan with which steps are finished, merged or still open, each helper run that is still in play with its run id and state, and any question that is still open. What was decided is written down in the project's map and need not be repeated.";

impl Actor {
    /// Put a message behind the running turn.
    pub(super) async fn enqueue(
        &mut self,
        turn_id: String,
        input: Vec<InputPart>,
    ) -> Result<StartAnswer, ApiError> {
        let queued = QueuedTurn {
            turn_id: turn_id.clone(),
            thread_id: self.thread_id.clone(),
            created_at: now_ms(),
            input,
            held: false,
        };
        self.engine.store.push_queued(&queued).await?;
        self.queue.push_back(queued);
        self.engine.emit_queued(&self.thread_id).await;
        Ok(StartAnswer {
            turn_id,
            queued: true,
            steered: false,
        })
    }

    /// Start the next waiting message when nothing runs. Held messages are left alone.
    pub(super) async fn pump(&mut self) {
        while self.turn.is_none() {
            let Some(next) = self.queue.pop_front() else {
                // Nothing of the person's waits: a helper's news is told now.
                if std::mem::take(&mut self.wake) && !self.told.is_empty() {
                    self.waking = true;
                    self.compacting = false;
                    self.begin_turn(crate::util::new_id(), Vec::new(), None)
                        .await;
                    self.waking = false;
                } else if let Some(used) = self.compact_due().await {
                    // Nothing runs and nothing waits: the moment to make room.
                    self.compacting = true;
                    self.compacted_at = Some(used);
                    // What it was told of the project may be gone with the rest.
                    self.brief_told = None;
                    self.waking = true;
                    self.wake_notice = COMPACT_NOTICE.to_owned();
                    self.begin_turn(
                        crate::util::new_id(),
                        vec![InputPart::Text {
                            text: COMPACT_COMMAND.to_owned(),
                        }],
                        None,
                    )
                    .await;
                    self.waking = false;
                }
                return;
            };
            if let Err(e) = self.engine.store.remove_queued(&next.turn_id).await {
                tracing::error!(
                    "thread {}: waiting message not removed: {e}",
                    self.thread_id
                );
            }
            self.engine.emit_queued(&self.thread_id).await;
            self.compacting = false;
            // "@helper task" is for that helper, not for the thread's own agent.
            let to_helper = match self.engine.thread(&self.thread_id).await {
                Ok(thread) if crate::team::may_lead(&thread) => crate::team::handover(
                    &next.input,
                    &crate::team::team_for(&self.engine, &thread).await,
                ),
                _ => None,
            };
            match to_helper {
                Some((helper, task)) => {
                    self.begin_direct(next.turn_id, helper, task, next.input, None)
                        .await
                }
                None => self.begin_turn(next.turn_id, next.input, None).await,
            }
        }
    }

    /// How much context is in use, when it is time for the app to ask the thread's agent to
    /// compact the conversation: the thread is one the person talks in, the
    /// context in use has reached the person's setting, the agent has a compact
    /// command, and the last compaction asked for was not for nothing.
    async fn compact_due(&mut self) -> Option<u64> {
        if self.compacting {
            return None;
        }
        let thread = self.engine.thread(&self.thread_id).await.ok()?;
        if !crate::team::may_lead(&thread) {
            return None;
        }
        let usage = thread.usage.as_ref()?;
        let (used, window) = (usage.context_used?, usage.context_window?);
        if window == 0 {
            return None;
        }
        if let Some(last) = self.compacted_at {
            if used * 10 < last * 8 {
                // Well below where it was: the compaction took.
                self.compacted_at = None;
            } else if used * 10 < last * 11 {
                // About where it was when the app last asked: asking again would not help.
                return None;
            }
        }
        // The person's mark in tokens, or nine tenths of a context that is smaller than it:
        // the app's own compaction says what to keep, so it goes before the agent's.
        let at = u64::from(self.engine.store.settings().await.ok()?.compact_at_tokens);
        if at == 0 || used < at.min(window * 9 / 10) {
            return None;
        }
        let provider = self.engine.providers.get(&thread.provider_id)?;
        let key = (thread.provider_id.clone(), thread.workspace.path.clone());
        let known = {
            let map = self
                .engine
                .commands
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            map.get(&key).map(|(_, c)| c.clone())
        };
        let commands = match known {
            Some(c) => c,
            None => {
                let asked = tokio::time::timeout(
                    std::time::Duration::from_secs(5),
                    provider.commands(std::path::Path::new(&thread.workspace.path)),
                )
                .await
                .ok()
                .flatten();
                match asked {
                    Some(c) => c,
                    // What the look at the providers found: its commands in no folder.
                    None => {
                        self.engine
                            .providers
                            .info(&thread.provider_id)?
                            .capabilities
                            .slash_commands
                    }
                }
            }
        };
        commands
            .iter()
            .any(|c| c.name.trim_start_matches('/') == "compact")
            .then_some(used)
    }

    pub(super) async fn cancel_queued(&mut self, turn_id: &str) -> Result<(), ApiError> {
        let in_queue = self.queue.iter().position(|q| q.turn_id == turn_id);
        let in_held = self.held.iter().position(|q| q.turn_id == turn_id);
        if in_queue.is_none() && in_held.is_none() {
            return Err(not_waiting());
        }
        self.engine.store.remove_queued(turn_id).await?;
        if let Some(i) = in_queue {
            self.queue.remove(i);
        }
        if let Some(i) = in_held {
            self.held.remove(i);
        }
        self.engine.emit_queued(&self.thread_id).await;
        Ok(())
    }

    /// A waiting message goes to the front: the next to start. A held one is let go by it.
    pub(super) async fn queue_first(&mut self, turn_id: &str) -> Result<(), ApiError> {
        let in_queue = self.queue.iter().position(|q| q.turn_id == turn_id);
        let in_held = self.held.iter().position(|q| q.turn_id == turn_id);
        let mut message = match (in_queue, in_held) {
            (Some(0), _) => return Ok(()),
            (Some(i), _) => self.queue.remove(i).ok_or_else(not_waiting)?,
            (None, Some(i)) => self.held.remove(i),
            (None, None) => return Err(not_waiting()),
        };
        // Before the one that is first now, so the order is the same after a restart.
        let at = self
            .queue
            .front()
            .map_or_else(now_ms, |first| first.created_at - 1);
        self.engine.store.place_queued(turn_id, at).await?;
        message.held = false;
        message.created_at = at;
        self.queue.push_front(message);
        self.engine.emit_queued(&self.thread_id).await;
        Ok(())
    }

    /// A held message is sent: it waits behind what already waits, or starts at once.
    pub(super) async fn send_queued(&mut self, turn_id: &str) -> Result<StartAnswer, ApiError> {
        if self.queue.iter().any(|q| q.turn_id == turn_id) {
            return Ok(StartAnswer {
                turn_id: turn_id.to_owned(),
                queued: true,
                steered: false,
            });
        }
        let Some(i) = self.held.iter().position(|q| q.turn_id == turn_id) else {
            return Err(not_waiting());
        };
        let now = now_ms();
        self.engine.store.release_queued(turn_id, now).await?;
        let mut message = self.held.remove(i);
        message.held = false;
        message.created_at = now;
        self.queue.push_back(message);
        self.engine.emit_queued(&self.thread_id).await;
        Ok(StartAnswer {
            turn_id: turn_id.to_owned(),
            queued: self.turn.is_some() || self.queue.len() > 1,
            steered: false,
        })
    }

    /// Hand a message to the running turn, if the provider can take it. `None` when it
    /// cannot (the message is then queued as usual).
    pub(super) async fn try_steer(&mut self, input: &[InputPart]) -> Option<StartAnswer> {
        let state = self.turn.as_ref()?;
        if state.sessionless() || state.interrupt_deadline.is_some() {
            return None;
        }
        let session = self.live.as_ref()?.session.clone();
        let thread = self.engine.thread(&self.thread_id).await.ok()?;
        let rules = self.engine.rules_for(&thread).await;
        let hooks = self.engine.hooks_for(&thread).await;
        let turn_input = TurnInput {
            parts: input.to_vec(),
            model: thread.model,
            effort: thread.effort,
            mode: thread.mode,
            hooks,
            access: thread.access,
            rules,
        };
        match timeout(self.engine.tuning.provider_call, session.steer(turn_input)).await {
            Ok(Ok(true)) => {}
            Ok(Ok(false)) => return None,
            Ok(Err(e)) => {
                tracing::warn!("thread {}: steering refused: {e}", self.thread_id);
                return None;
            }
            Err(_) => {
                tracing::warn!("thread {}: steering not answered in time", self.thread_id);
                return None;
            }
        }
        let state = self.turn.as_mut()?;
        state.last_event = Instant::now();
        let turn_id = state.turn.id.clone();
        let item = state.own_item(
            ItemStatus::Completed,
            None,
            ItemKind::UserMessage {
                parts: input.to_vec(),
            },
        );
        self.store_new_item(item).await;
        Some(StartAnswer {
            turn_id,
            queued: false,
            steered: true,
        })
    }
}
