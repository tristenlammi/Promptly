//! One conversation with the fake agent.

use std::sync::Arc;
use std::time::Duration;

use pp_protocol::timeline::{Answer, ApprovalDecision};
use pp_provider::{AgentEvent, AgentSession, ProviderError, TurnInput, TurnOutcome};
use tokio::sync::watch;

use crate::directives::Directives;
use crate::runner::{Inner, Pending, Runner, Stop};

/// How long `close` waits for a turn to wind down before it stops it by force.
const CLOSE_WAIT: Duration = Duration::from_secs(5);

/// What to hand back to resume a conversation that has had `turns` turns.
pub(crate) fn resume_token(turns: u32) -> String {
    format!("fake:v1:{turns}")
}

/// How many turns a token remembers, or `None` if it is not one of ours.
pub(crate) fn parse_resume_token(token: &str) -> Option<u32> {
    token.strip_prefix("fake:v1:")?.parse().ok()
}

pub(crate) struct FakeSession {
    inner: Arc<Inner>,
}

impl FakeSession {
    pub(crate) fn new(inner: Arc<Inner>) -> FakeSession {
        FakeSession { inner }
    }
}

impl Drop for FakeSession {
    fn drop(&mut self) {
        // The turn must not outlive the session. Nothing more is sent.
        let handle = self.inner.lock().handle.take();
        if let Some(handle) = handle {
            handle.abort();
        }
    }
}

#[async_trait::async_trait]
impl AgentSession for FakeSession {
    async fn start_turn(&self, input: TurnInput) -> Result<(), ProviderError> {
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let turn_no = {
            let mut state = self.inner.lock();
            if state.closed {
                return Err(ProviderError::Failed(
                    "The fake agent has stopped, so it can't take another message.".into(),
                ));
            }
            if state.running.is_some() {
                return Err(ProviderError::Failed(
                    "The fake agent is still working on the last message.".into(),
                ));
            }
            state.running = Some(cancel_tx);
            state.turns_done + 1
        };
        let directives = Directives::parse(&input.parts, input.mode);
        let handle = tokio::spawn(run_turn(
            self.inner.clone(),
            cancel_rx,
            turn_no,
            input,
            directives,
        ));
        self.inner.lock().handle = Some(handle);
        Ok(())
    }

    async fn interrupt(&self) -> Result<(), ProviderError> {
        if let Some(cancel) = &self.inner.lock().running {
            let _ = cancel.send(true);
        }
        Ok(())
    }

    async fn approve(
        &self,
        request_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), ProviderError> {
        let pending = self.inner.lock().pending.remove(request_id);
        match pending {
            Some(Pending::Approval(reply)) => {
                let _ = reply.send(decision);
                Ok(())
            }
            Some(other) => {
                self.inner
                    .lock()
                    .pending
                    .insert(request_id.to_owned(), other);
                Err(ProviderError::Failed(
                    "That request is a question, not something to approve.".into(),
                ))
            }
            None => Err(ProviderError::Failed(
                "Nothing is waiting for that approval any more.".into(),
            )),
        }
    }

    async fn answer(&self, request_id: &str, answers: Vec<Answer>) -> Result<(), ProviderError> {
        let pending = self.inner.lock().pending.remove(request_id);
        match pending {
            Some(Pending::Question(reply)) => {
                let _ = reply.send(answers);
                Ok(())
            }
            Some(other) => {
                self.inner
                    .lock()
                    .pending
                    .insert(request_id.to_owned(), other);
                Err(ProviderError::Failed(
                    "That request is an approval, not a question.".into(),
                ))
            }
            None => Err(ProviderError::Failed(
                "Nothing is waiting for that answer any more.".into(),
            )),
        }
    }

    async fn close(&self) {
        let handle = {
            let mut state = self.inner.lock();
            state.closed = true;
            if let Some(cancel) = &state.running {
                let _ = cancel.send(true);
            }
            state.handle.take()
        };
        if let Some(mut handle) = handle {
            if tokio::time::timeout(CLOSE_WAIT, &mut handle).await.is_err() {
                handle.abort();
            }
        }
        self.inner.emit_closed(None);
    }
}

/// One turn, start to finish. The last thing it does is send `TurnCompleted`, whatever
/// happened on the way.
async fn run_turn(
    inner: Arc<Inner>,
    cancel: watch::Receiver<bool>,
    turn_no: u32,
    input: TurnInput,
    directives: Directives,
) {
    let afterwards = directives.afterwards;
    let mut runner = Runner::new(inner.clone(), cancel, turn_no, input, directives);
    let (outcome, crash) = match runner.script().await {
        Ok(()) => (TurnOutcome::Completed, None),
        Err(Stop::Interrupted) => {
            runner.finish_open(pp_protocol::timeline::ItemStatus::Cancelled);
            (TurnOutcome::Interrupted, None)
        }
        Err(Stop::Fail(message)) => {
            runner.finish_open(pp_protocol::timeline::ItemStatus::Failed);
            (TurnOutcome::Failed { message }, None)
        }
        Err(Stop::Crash(message)) => {
            runner.finish_open(pp_protocol::timeline::ItemStatus::Failed);
            (
                TurnOutcome::Failed {
                    message: message.clone(),
                },
                Some(message),
            )
        }
    };

    // The turn is over from here: the next one may start as soon as `TurnCompleted` is seen.
    let (resume, model) = {
        let mut state = inner.lock();
        state.turns_done += 1;
        state.running = None;
        state.pending.clear();
        if crash.is_some() {
            state.closed = true;
        }
        (resume_token(state.turns_done), state.model.clone())
    };
    if crash.is_none() {
        // The same words serve as the place to pick the conversation up from: they hold
        // how many turns there have been.
        inner.emit(AgentEvent::Mark {
            mark: resume.clone(),
        });
        inner.emit(AgentEvent::SessionStarted {
            resume: Some(resume),
            model,
        });
    }
    inner.emit(AgentEvent::TurnCompleted { outcome });
    if afterwards {
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        let item = |status| pp_provider::AgentItem {
            id: format!("own-{turn_no}"),
            parent_id: None,
            status,
            kind: pp_protocol::timeline::ItemKind::AssistantMessage {
                text: "The build has ended.".into(),
            },
        };
        use pp_protocol::timeline::ItemStatus;
        inner.emit(AgentEvent::TurnStarted);
        inner.emit(AgentEvent::ItemStarted {
            item: item(ItemStatus::InProgress),
        });
        inner.emit(AgentEvent::ItemCompleted {
            item: item(ItemStatus::Completed),
        });
        inner.emit(AgentEvent::TurnCompleted {
            outcome: TurnOutcome::Completed,
        });
    }
    if let Some(message) = crash {
        inner.emit_closed(Some(message));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resume_tokens_round_trip() {
        assert_eq!(parse_resume_token(&resume_token(7)), Some(7));
        assert_eq!(parse_resume_token("nonsense"), None);
        assert_eq!(parse_resume_token("fake:v1:x"), None);
        assert_eq!(parse_resume_token("claude:abc"), None);
    }
}
