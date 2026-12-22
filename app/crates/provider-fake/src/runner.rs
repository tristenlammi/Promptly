//! What a running turn is made of: sending events, tracking the items in progress so they can
//! be completed whole (or cancelled), pausing, and waiting for the person's reply.
//!
//! Every wait in a turn can be cut short by `interrupt` (or `close`): it returns
//! [`Stop::Interrupted`], the script unwinds with `?`, and the turn's last step completes
//! whatever was still in progress.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use pp_protocol::timeline::{
    Answer, ApprovalDecision, ApprovalRequest, DeltaField, ItemKind, ItemStatus, Question,
};
use pp_provider::{AgentEvent, AgentItem, EventSink, TurnInput};
use tokio::sync::{oneshot, watch};

use crate::directives::Directives;
use crate::text::chunks;

/// How fast the fake agent goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Pace {
    /// Pauses between steps and between pieces of text, like a real agent.
    Realistic,
    /// No pauses at all, for tests.
    Instant,
}

/// What the turn is waiting for from the person.
pub(crate) enum Pending {
    Approval(oneshot::Sender<ApprovalDecision>),
    Question(oneshot::Sender<Vec<Answer>>),
}

pub(crate) struct State {
    pub model: Option<String>,
    /// Set while a turn runs: sending `true` interrupts it.
    pub running: Option<watch::Sender<bool>>,
    pub closed: bool,
    /// Turns this conversation has had, the ones before a resume included.
    pub turns_done: u32,
    /// Turns remembered from before a resume; told in the first answer, once.
    pub resumed_turns: Option<u32>,
    /// The conversation branched off another one (a side chat); told with `resumed_turns`.
    pub forked: bool,
    /// The goal set with `/goal`, until it is met or cleared.
    pub goal: Option<String>,
    /// A resume token that was not known; told in the first turn, once.
    pub unknown_resume: bool,
    pub pending: HashMap<String, Pending>,
    /// "Approve for this thread" was said for file changes / for commands.
    pub auto_files: bool,
    pub auto_commands: bool,
    pub handle: Option<tokio::task::JoinHandle<()>>,
}

/// What a session and its running turn share.
pub(crate) struct Inner {
    events: EventSink,
    pub pace: Pace,
    pub cwd: PathBuf,
    /// The file of tools the app gave.
    pub given: Option<PathBuf>,
    state: Mutex<State>,
    counter: AtomicU64,
    closed_sent: AtomicBool,
}

impl Inner {
    pub(crate) fn new(
        events: EventSink,
        pace: Pace,
        cwd: PathBuf,
        given: Option<PathBuf>,
        state: State,
    ) -> Inner {
        Inner {
            events,
            pace,
            cwd,
            given,
            state: Mutex::new(state),
            counter: AtomicU64::new(0),
            closed_sent: AtomicBool::new(false),
        }
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Send an event. After `Closed` nothing more is sent.
    pub(crate) fn emit(&self, event: AgentEvent) {
        if !self.closed_sent.load(Ordering::SeqCst) {
            let _ = self.events.send(event);
        }
    }

    /// Send `Closed`, once.
    pub(crate) fn emit_closed(&self, error: Option<String>) {
        if !self.closed_sent.swap(true, Ordering::SeqCst) {
            let _ = self.events.send(AgentEvent::Closed { error });
        }
    }

    /// A new id, unique in this session: `item-1`, `req-2`, ...
    pub(crate) fn next_id(&self, prefix: &str) -> String {
        format!(
            "{prefix}-{}",
            self.counter.fetch_add(1, Ordering::SeqCst) + 1
        )
    }
}

/// Why a turn stopped early.
pub(crate) enum Stop {
    Interrupted,
    /// The turn fails with this message.
    Fail(String),
    /// The session dies with this message, mid-turn.
    Crash(String),
}

pub(crate) type Step<T = ()> = Result<T, Stop>;

/// How long a pause is, in the realistic pace.
#[derive(Clone, Copy)]
pub(crate) enum Tempo {
    /// Between two items.
    Step,
    Reasoning,
    Text,
    Output,
    Slow,
    Fast,
}

impl Tempo {
    fn millis(self) -> u64 {
        match self {
            Tempo::Step => 150,
            Tempo::Reasoning => 40,
            Tempo::Text => 20,
            Tempo::Output => 90,
            Tempo::Slow => 250,
            Tempo::Fast => 3,
        }
    }
}

pub(crate) struct Runner {
    pub inner: Arc<Inner>,
    cancel: watch::Receiver<bool>,
    open: Vec<AgentItem>,
    pub turn_no: u32,
    /// What the answer at the end reports having done.
    pub notes: Vec<String>,
    pub input: TurnInput,
    pub d: Directives,
}

/// Resolves when the turn is interrupted; never, if nobody can interrupt it any more.
async fn cancelled(rx: &mut watch::Receiver<bool>) {
    if rx.wait_for(|v| *v).await.is_err() {
        std::future::pending::<()>().await;
    }
}

impl Runner {
    pub(crate) fn new(
        inner: Arc<Inner>,
        cancel: watch::Receiver<bool>,
        turn_no: u32,
        input: TurnInput,
        d: Directives,
    ) -> Runner {
        Runner {
            inner,
            cancel,
            open: Vec::new(),
            turn_no,
            notes: Vec::new(),
            input,
            d,
        }
    }

    pub(crate) fn emit(&self, event: AgentEvent) {
        self.inner.emit(event);
    }

    /// Start an item. Returns its id.
    pub(crate) fn begin(&mut self, kind: ItemKind, parent: Option<&str>) -> String {
        let id = self.inner.next_id("item");
        let item = AgentItem {
            id: id.clone(),
            parent_id: parent.map(str::to_owned),
            status: ItemStatus::InProgress,
            kind,
        };
        self.emit(AgentEvent::ItemStarted { item: item.clone() });
        self.open.push(item);
        id
    }

    /// Add text to a field of an item in progress.
    pub(crate) fn delta(&mut self, id: &str, field: DeltaField, text: &str) {
        if let Some(item) = self.open.iter_mut().find(|i| i.id == id) {
            match (&mut item.kind, field) {
                (ItemKind::AssistantMessage { text: t }, DeltaField::Text)
                | (ItemKind::Reasoning { text: t }, DeltaField::Text)
                | (ItemKind::Plan { markdown: t }, DeltaField::Text)
                | (ItemKind::Command { output: t, .. }, DeltaField::Output) => t.push_str(text),
                (ItemKind::Tool { output, .. }, DeltaField::Output) => {
                    output.get_or_insert_with(String::new).push_str(text)
                }
                _ => return,
            }
            self.emit(AgentEvent::ItemDelta {
                item_id: id.to_owned(),
                field,
                text: text.to_owned(),
            });
        }
    }

    /// Replace the content of an item that is still in progress (a to-do list that changed).
    pub(crate) fn update(&mut self, id: &str, kind: ItemKind) {
        if let Some(item) = self.open.iter_mut().find(|i| i.id == id) {
            item.kind = kind;
            let whole = item.clone();
            self.emit(AgentEvent::ItemUpdated { item: whole });
        }
    }

    /// End an item with `status`.
    pub(crate) fn finish(&mut self, id: &str, status: ItemStatus) {
        self.finish_with(id, status, |_| {});
    }

    /// End an item with `status`, after changing its content (an exit code, a summary).
    pub(crate) fn finish_with(
        &mut self,
        id: &str,
        status: ItemStatus,
        change: impl FnOnce(&mut ItemKind),
    ) {
        if let Some(pos) = self.open.iter().position(|i| i.id == id) {
            let mut item = self.open.remove(pos);
            item.status = status;
            change(&mut item.kind);
            self.emit(AgentEvent::ItemCompleted { item });
        }
    }

    /// An item that is over as soon as it starts.
    pub(crate) fn instant_item(&mut self, kind: ItemKind, status: ItemStatus) -> String {
        let id = self.begin(kind, None);
        self.finish(&id, status);
        id
    }

    pub(crate) fn notice(&mut self, text: &str) {
        self.instant_item(
            ItemKind::Notice { text: text.into() },
            ItemStatus::Completed,
        );
    }

    /// End everything still in progress with `status`.
    pub(crate) fn finish_open(&mut self, status: ItemStatus) {
        let ids: Vec<String> = self.open.iter().rev().map(|i| i.id.clone()).collect();
        for id in ids {
            self.finish(&id, status);
        }
    }

    /// Stop for a moment, or until interrupted.
    pub(crate) async fn pause(&mut self, tempo: Tempo) -> Step {
        if *self.cancel.borrow() {
            return Err(Stop::Interrupted);
        }
        match self.inner.pace {
            Pace::Instant => tokio::task::yield_now().await,
            Pace::Realistic => {
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(tempo.millis())) => {}
                    _ = cancelled(&mut self.cancel) => return Err(Stop::Interrupted),
                }
            }
        }
        if *self.cancel.borrow() {
            return Err(Stop::Interrupted);
        }
        Ok(())
    }

    /// Wait up to `max` for an interrupt. Returns `Ok` if none came.
    pub(crate) async fn park(&mut self, max: Duration) -> Step {
        tokio::select! {
            _ = tokio::time::sleep(max) => Ok(()),
            _ = cancelled(&mut self.cancel) => Err(Stop::Interrupted),
        }
    }

    /// Stream `text` into a field of an item, a piece at a time.
    pub(crate) async fn stream(
        &mut self,
        id: &str,
        field: DeltaField,
        text: &str,
        size: usize,
        tempo: Tempo,
    ) -> Step {
        for piece in chunks(text, size) {
            self.delta(id, field, &piece);
            self.pause(tempo).await?;
        }
        Ok(())
    }

    /// Ask for a yes or no and wait for it.
    pub(crate) async fn approval(
        &mut self,
        request: ApprovalRequest,
        parent: Option<String>,
    ) -> Step<ApprovalDecision> {
        let id = self.inner.next_id("req");
        let (tx, rx) = oneshot::channel();
        self.inner
            .lock()
            .pending
            .insert(id.clone(), Pending::Approval(tx));
        self.emit(AgentEvent::ApprovalRequested {
            request_id: id.clone(),
            parent_id: parent,
            request,
        });
        self.wait_reply(&id, rx).await
    }

    /// Ask without waiting. Its id, to take it back with.
    pub(crate) fn request_given_up(&mut self, request: ApprovalRequest) -> String {
        let id = self.inner.next_id("req");
        self.emit(AgentEvent::ApprovalRequested {
            request_id: id.clone(),
            parent_id: None,
            request,
        });
        id
    }

    /// Ask the person something and wait for the answer.
    pub(crate) async fn question(
        &mut self,
        questions: Vec<Question>,
        parent: Option<String>,
    ) -> Step<Vec<Answer>> {
        let id = self.inner.next_id("req");
        let (tx, rx) = oneshot::channel();
        self.inner
            .lock()
            .pending
            .insert(id.clone(), Pending::Question(tx));
        self.emit(AgentEvent::QuestionAsked {
            request_id: id.clone(),
            parent_id: parent,
            questions,
        });
        self.wait_reply(&id, rx).await
    }

    async fn wait_reply<T>(&mut self, id: &str, rx: oneshot::Receiver<T>) -> Step<T> {
        let reply = tokio::select! {
            r = rx => r.ok(),
            _ = cancelled(&mut self.cancel) => None,
        };
        self.inner.lock().pending.remove(id);
        reply.ok_or(Stop::Interrupted)
    }
}
