//! One task per thread that has work: it owns the thread's agent session and its running
//! turn, turns what the provider sends into the timeline, and starts waiting messages in
//! order.
//!
//! Everything that changes a thread's session or turn goes through its actor's command
//! queue, so two requests can never race on one thread. The actor never waits on a provider
//! without a time limit, and while a session is starting it still listens for a stop.
//!
//! * `queue`: waiting messages (held ones too), steering, taking a message back.
//! * `setup_turn`: the project's setup command as a first turn of a new worktree.

mod direct_turn;
mod queue;
mod setup_turn;

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use pp_protocol::api::threads::{
    Thread, ThreadItem, ThreadItemDelta, ThreadItemDeltaEvent, ThreadItemEvent, ThreadStatus,
    ThreadTurn, ThreadTurnEvent,
};
use pp_protocol::timeline::{
    Answer, ApprovalDecision, DeltaField, InputPart, Item, ItemKind, ItemStatus, Turn, TurnStatus,
};
use pp_protocol::ApiError;
use pp_provider::{AgentEvent, AgentItem, AgentSession, SessionConfig, TurnInput, TurnOutcome};
use pp_store::QueuedTurn;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::timeout;

use crate::core::{is_dir, Engine};
use crate::setup::{SetupEvent, SetupRun};
use crate::timeline::{append_delta, finished, spoken, Open, TurnState};
use crate::util::{now_ms, preview_from, spoken_duration, text_of};

/// How long closing a session may take.
const CLOSE_LIMIT: Duration = Duration::from_secs(5);
/// How often the actor looks at its clocks (streamed text to write, a stop that is late, a
/// session idle too long, a turn gone silent).
const TICK: Duration = Duration::from_millis(250);

type Reply<T> = oneshot::Sender<Result<T, ApiError>>;

/// What became of a message.
#[derive(Debug, Clone)]
pub struct StartAnswer {
    pub turn_id: String,
    /// It waits behind the running turn.
    pub queued: bool,
    /// It was handed to the running turn.
    pub steered: bool,
}

pub enum Cmd {
    /// A message. Starts a turn, or waits behind the running one, or (with `steer`, when
    /// the provider can) goes into the running one.
    Start {
        turn_id: String,
        input: Vec<InputPart>,
        steer: bool,
        reply: Reply<StartAnswer>,
    },
    /// A task for one of the team's helpers, handed over by the person: a turn of this
    /// thread its own agent takes no part in. Refused while the thread is working.
    Direct {
        turn_id: String,
        helper: String,
        task: String,
        input: Vec<InputPart>,
        reply: Reply<StartAnswer>,
    },
    /// Take back a waiting message.
    CancelQueued {
        turn_id: String,
        reply: Reply<()>,
    },
    /// Move a waiting message to the front of the line.
    QueueFirst {
        turn_id: String,
        reply: Reply<()>,
    },
    /// Send a held message.
    SendQueued {
        turn_id: String,
        reply: Reply<StartAnswer>,
    },
    /// News of a helper that worked in the background for this thread's agent (it finished,
    /// failed or was stopped). The agent is told at once when it is free, in a turn of its
    /// own; otherwise with what it is given next.
    HelperNews {
        note: String,
        /// What the timeline says the turn is for, when the news gets a turn of its own.
        notice: String,
    },
    /// Begin a turn for the news that is kept for the thread's agent, when there is any and
    /// nothing runs (it came just before the app was closed).
    Wake {
        notice: String,
    },
    /// The access this thread works under has changed: requests that are waiting and that
    /// the new access would not have asked about are answered.
    AccessChanged,
    /// The thread is given other tools than before: its agent's program starts again, with
    /// the conversation as it is, before its next turn.
    ToolsChanged,
    /// Something the thread's agent is to be told with what it is given next. Unlike
    /// [`Cmd::HelperNews`] it gets no turn of its own: it is not worth waking the agent for.
    Tell {
        note: String,
    },
    /// Ask the person before the app does something for the thread's agent. `always`: also
    /// when the agent has full access. No answer comes when the turn ends first.
    AskHere {
        request: Box<pp_protocol::timeline::ApprovalRequest>,
        always: bool,
        reply: oneshot::Sender<ApprovalDecision>,
    },
    /// Put an item of the app's own on the running turn's timeline. Answers its id.
    ShowItem {
        kind: Box<ItemKind>,
        reply: oneshot::Sender<Result<String, String>>,
    },
    /// Show the person the plan the thread's agent made for its team. Answers the id of the
    /// item that holds it.
    ShowPlan {
        steps: Vec<pp_protocol::timeline::PlanStep>,
        note: Option<String>,
        /// Waiting for the person, or started already.
        state: pp_protocol::timeline::PlanState,
        reply: oneshot::Sender<Result<String, String>>,
    },
    /// Run the project's setup command as the thread's first turn.
    Setup {
        command: String,
    },
    Interrupt {
        reply: Reply<()>,
    },
    Approve {
        request_id: String,
        decision: ApprovalDecision,
        reply: Reply<()>,
    },
    Answer {
        request_id: String,
        answers: Vec<Answer>,
        reply: Reply<()>,
    },
    /// Close the session so the next turn starts a new one (after a rewind). Refused while a
    /// turn runs.
    Reset {
        reply: Reply<()>,
    },
    /// The running turn's unfinished items as they are in memory (their text may be ahead of
    /// the database).
    Snapshot {
        reply: oneshot::Sender<Vec<Item>>,
    },
    /// Close the session if no turn runs: too many are open.
    Evict,
    /// Stop the turn, close the session, end the task.
    Stop {
        reply: oneshot::Sender<()>,
    },
}

pub struct Handle {
    pub tx: mpsc::Sender<Cmd>,
    join: JoinHandle<()>,
}

impl Handle {
    /// Cuts the actor's task off (its session and the agent's process tree are dropped).
    pub fn abort_handle(&self) -> tokio::task::AbortHandle {
        self.join.abort_handle()
    }

    /// Ask the actor to stop and wait for it, at most `limit`; then it is cut off.
    pub async fn stop(self, limit: Duration) {
        let (reply, rx) = oneshot::channel();
        if self.tx.send(Cmd::Stop { reply }).await.is_ok() {
            let _ = timeout(limit, rx).await;
        }
        let mut join = self.join;
        if timeout(Duration::from_secs(1), &mut join).await.is_err() {
            tracing::warn!("a thread's task did not stop in time and was cut off");
            join.abort();
        }
    }
}

pub fn spawn(engine: Arc<Engine>, thread_id: String) -> Handle {
    let (tx, rx) = mpsc::channel(64);
    let actor = Actor {
        engine,
        thread_id,
        me: tx.downgrade(),
        rx,
        live: None,
        turn: None,
        queue: VecDeque::new(),
        held: Vec::new(),
        deferred: VecDeque::new(),
        setup: None,
        direct: None,
        wake: false,
        waking: false,
        wake_notice: crate::team::WAKE_NOTICE.to_owned(),
        compacted_at: None,
        brief_told: None,
        renew: false,
        own_inside: false,
        compacting: false,
        told: Vec::new(),
        busy: None,
        saved_point_problem: None,
    };
    Handle {
        tx,
        join: tokio::spawn(actor.run()),
    }
}

struct Live {
    session: Arc<dyn AgentSession>,
    events: mpsc::UnboundedReceiver<AgentEvent>,
    /// Since when nothing happened in it.
    idle_since: Instant,
}

struct Actor {
    engine: Arc<Engine>,
    thread_id: String,
    /// Weak, so the actor alone does not keep its own queue open.
    me: mpsc::WeakSender<Cmd>,
    rx: mpsc::Receiver<Cmd>,
    live: Option<Live>,
    turn: Option<TurnState>,
    /// Waiting messages that start on their own, oldest first.
    queue: VecDeque<QueuedTurn>,
    /// Waiting messages held since the app last stopped: they start only when sent again.
    held: Vec<QueuedTurn>,
    /// Commands that came while a session was starting, to be handled next.
    deferred: VecDeque<Cmd>,
    /// The setup command of the running setup turn.
    setup: Option<SetupRun>,
    /// The helper working on a task the person handed it, while that turn runs.
    direct: Option<direct_turn::DirectRun>,
    /// A helper that worked in the background has news: when nothing runs and nothing
    /// waits, the agent is given a turn to hear it.
    wake: bool,
    /// The turn being begun is such a turn: nobody typed its message.
    waking: bool,
    /// What the timeline says such a turn is for.
    wake_notice: String,
    /// How much context was in use when the app last asked for a compaction. `None` once
    /// use has fallen well below it (the compaction took).
    compacted_at: Option<u64>,
    /// What a coordinating agent was last told of the person's preferences, shelf, playbooks
    /// and skills. It is told again when they change, and after its conversation was
    /// compacted.
    brief_told: Option<String>,
    /// The agent's program is to start again before the next turn: its tools have changed.
    renew: bool,
    /// The agent began to work by itself while a turn was being started: the next end of a
    /// turn is the end of that.
    own_inside: bool,
    /// The app asked for a compaction and no other turn has run since.
    compacting: bool,
    /// What the thread's agent is to be told with the next message: helpers' work it was not
    /// there for.
    told: Vec<String>,
    /// Set while a turn runs: its folder counts as busy (see `crate::busy`).
    busy: Option<crate::busy::Mark>,
    /// The last "no saved point before this turn" notice given, so it is not repeated.
    saved_point_problem: Option<String>,
}

/// How starting a session went.
enum Started {
    Ready,
    Failed(String),
    /// The person stopped the turn, or the engine is stopping.
    Stopped,
}

async fn next_event(live: &mut Option<Live>) -> AgentEvent {
    match live {
        Some(l) => l.events.recv().await.unwrap_or(AgentEvent::Closed {
            error: Some("The agent stopped without saying why.".into()),
        }),
        None => std::future::pending().await,
    }
}

async fn next_setup(setup: &mut Option<SetupRun>) -> SetupEvent {
    match setup {
        Some(s) => s.events.recv().await.unwrap_or(SetupEvent::Done {
            exit_code: None,
            duration_ms: 0,
            problem: Some("The setup command stopped unexpectedly.".into()),
        }),
        None => std::future::pending().await,
    }
}

impl Actor {
    async fn run(mut self) {
        match self.engine.store.queued(&self.thread_id).await {
            Ok(list) => {
                for q in list {
                    if q.held {
                        self.held.push(q);
                    } else {
                        self.queue.push_back(q);
                    }
                }
            }
            Err(e) => tracing::error!("thread {}: waiting messages not read: {e}", self.thread_id),
        }
        match self.engine.store.told(&self.thread_id).await {
            Ok(told) => self.told = told,
            Err(e) => tracing::error!(
                "thread {}: notes for its agent not read: {e}",
                self.thread_id
            ),
        }
        let mut tick = tokio::time::interval(TICK);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            if let Some(cmd) = self.deferred.pop_front() {
                if self.command(cmd).await {
                    return;
                }
                self.pump().await;
                continue;
            }
            tokio::select! {
                cmd = self.rx.recv() => match cmd {
                    Some(cmd) => {
                        if self.command(cmd).await {
                            return;
                        }
                    }
                    None => {
                        self.shutdown().await;
                        return;
                    }
                },
                event = next_event(&mut self.live) => self.on_event(event).await,
                event = next_setup(&mut self.setup) => self.on_setup(event).await,
                done = direct_turn::next_direct(&mut self.direct) => self.on_direct(done).await,
                _ = tick.tick() => self.tick().await,
            }
            self.pump().await;
        }
    }

    // ---- commands -------------------------------------------------------------------------

    /// Handle one command. True when the actor is to end (it was told to stop).
    async fn command(&mut self, cmd: Cmd) -> bool {
        match cmd {
            Cmd::Start {
                turn_id,
                input,
                steer,
                reply,
            } => {
                if self.turn.is_some() {
                    if steer {
                        if let Some(answer) = self.try_steer(&input).await {
                            let _ = reply.send(Ok(answer));
                            return false;
                        }
                    }
                    let _ = reply.send(self.enqueue(turn_id, input).await);
                } else if !self.queue.is_empty() {
                    let _ = reply.send(self.enqueue(turn_id, input).await);
                } else {
                    self.begin_turn(turn_id, input, Some(reply)).await;
                }
            }
            Cmd::Direct {
                turn_id,
                helper,
                task,
                input,
                reply,
            } => {
                // Behind what is running or waiting: it waits its turn like any message,
                // and goes to the helper when it comes up (`pump`).
                if self.turn.is_some() || !self.queue.is_empty() {
                    let _ = reply.send(self.enqueue(turn_id, input).await);
                } else {
                    self.begin_direct(turn_id, helper, task, input, Some(reply))
                        .await;
                }
            }
            Cmd::CancelQueued { turn_id, reply } => {
                let _ = reply.send(self.cancel_queued(&turn_id).await);
            }
            Cmd::QueueFirst { turn_id, reply } => {
                let _ = reply.send(self.queue_first(&turn_id).await);
            }
            Cmd::SendQueued { turn_id, reply } => {
                let _ = reply.send(self.send_queued(&turn_id).await);
            }
            Cmd::AskHere {
                request,
                always,
                reply,
            } => self.ask_here(*request, always, reply).await,
            Cmd::ShowItem { kind, reply } => {
                let shown = match &self.turn {
                    Some(state) => {
                        // A question stays open until the person has answered it.
                        let status = match *kind {
                            ItemKind::Question { .. } => ItemStatus::InProgress,
                            _ => ItemStatus::Completed,
                        };
                        let item = state.own_item(status, None, *kind);
                        match self.store_new_item(item).await {
                            Some(item) => Ok(item.id),
                            None => Err("It could not be kept.".to_owned()),
                        }
                    }
                    None => Err("No turn is running to show it in.".to_owned()),
                };
                let _ = reply.send(shown);
            }
            Cmd::ShowPlan {
                steps,
                note,
                state: standing,
                reply,
            } => {
                let shown = match &self.turn {
                    Some(state) => {
                        let item = state.own_item(
                            ItemStatus::Completed,
                            None,
                            ItemKind::TeamPlan {
                                steps,
                                note,
                                state: standing,
                                limit: None,
                            },
                        );
                        match self.store_new_item(item).await {
                            Some(item) => Ok(item.id),
                            None => Err("The plan could not be kept.".to_owned()),
                        }
                    }
                    None => Err("No turn is running to show the plan in.".to_owned()),
                };
                let _ = reply.send(shown);
            }
            Cmd::ToolsChanged => {
                self.renew = true;
                if self.turn.is_none() {
                    self.close_session().await;
                }
            }
            Cmd::AccessChanged => {
                let Ok(thread) = self.engine.thread(&self.thread_id).await else {
                    return false;
                };
                if self.access_meant(&thread).await != pp_protocol::Access::FullAccess {
                    return false;
                }
                let waiting: Vec<String> = self
                    .turn
                    .as_ref()
                    .map(|s| {
                        s.requests
                            .iter()
                            .filter(|(id, _)| !s.own_requests.contains_key(*id))
                            .filter(|(_, item)| {
                                matches!(&item.kind, ItemKind::Approval { request, decision: None, .. }
                                    if !matches!(request, pp_protocol::timeline::ApprovalRequest::Plan { .. }))
                            })
                            .map(|(id, _)| id.clone())
                            .collect()
                    })
                    .unwrap_or_default();
                for id in waiting {
                    let yes = Response::Decision(ApprovalDecision::Approve);
                    if let Err(e) = self.respond(&id, yes, false).await {
                        tracing::debug!("a waiting request was not answered: {}", e.message);
                    }
                }
            }
            Cmd::Tell { note } => self.tell_later(note).await,
            Cmd::HelperNews { note, notice } => {
                self.wake_notice = notice;
                self.tell_later(note).await;
                self.wake = true;
            }
            Cmd::Wake { notice } => {
                self.wake_notice = notice;
                self.wake = true;
            }
            Cmd::Setup { command } => self.begin_setup(command).await,
            Cmd::Interrupt { reply } => {
                let r = self.interrupt().await;
                let _ = reply.send(r);
            }
            Cmd::Approve {
                request_id,
                decision,
                reply,
            } => {
                let r = self
                    .respond(&request_id, Response::Decision(decision), true)
                    .await;
                let _ = reply.send(r);
            }
            Cmd::Answer {
                request_id,
                answers,
                reply,
            } => {
                let r = self
                    .respond(&request_id, Response::Answers(answers), true)
                    .await;
                let _ = reply.send(r);
            }
            Cmd::Reset { reply } => {
                let r = if self.turn.is_some() {
                    Err(ApiError::conflict(
                        "A turn is running in this thread. Stop it first.",
                    ))
                } else {
                    self.close_session().await;
                    Ok(())
                };
                let _ = reply.send(r);
            }
            Cmd::Snapshot { reply } => {
                let _ = reply.send(self.snapshot());
            }
            Cmd::Evict => {
                if self.turn.is_none() {
                    self.close_session().await;
                } else if let (Some(_), Some(me)) = (&self.live, self.me.upgrade()) {
                    // Busy after all: it still counts.
                    self.engine.sessions.opened(&self.thread_id, me);
                }
            }
            Cmd::Stop { reply } => {
                self.shutdown().await;
                let _ = reply.send(());
                return true;
            }
        }
        false
    }

    fn snapshot(&self) -> Vec<Item> {
        self.turn
            .as_ref()
            .map(|s| {
                s.open
                    .values()
                    .map(|o| o.item.clone())
                    .chain(s.requests.values().cloned())
                    .collect()
            })
            .unwrap_or_default()
    }

    // ---- a turn's life --------------------------------------------------------------------

    async fn begin_turn(
        &mut self,
        turn_id: String,
        input: Vec<InputPart>,
        reply: Option<Reply<StartAnswer>>,
    ) {
        let engine = self.engine.clone();
        let thread = match engine.thread(&self.thread_id).await {
            Ok(t) => t,
            Err(e) => {
                if let Some(r) = reply {
                    let _ = r.send(Err(e));
                }
                return;
            }
        };
        let workspace = PathBuf::from(&thread.workspace.path);
        // Waits while a restore of the folder runs; from here on a restore is refused.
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
            if let Some(r) = reply {
                let _ = r.send(Err(e.into()));
            }
            return;
        }
        tracing::info!(
            "thread {}: turn started provider={} model={}",
            self.thread_id,
            thread.provider_id,
            thread.model.as_deref().unwrap_or("default")
        );
        let state = TurnState::new(turn, workspace.clone());
        // A turn the app began to give the agent a helper's news has no message of the
        // person's: the timeline says what it is instead.
        let waking = std::mem::take(&mut self.waking);
        let message = state.own_item(
            ItemStatus::Completed,
            None,
            if waking {
                ItemKind::Notice {
                    text: self.wake_notice.clone(),
                }
            } else {
                ItemKind::UserMessage {
                    parts: input.clone(),
                }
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
        if let Some(r) = reply {
            let _ = r.send(Ok(StartAnswer {
                turn_id,
                queued: false,
                steered: false,
            }));
        }

        if !is_dir(&workspace).await {
            self.fail_turn(format!(
                "The folder {} isn't there any more.",
                workspace.display()
            ))
            .await;
            return;
        }
        if self.saved_point_before(&workspace).await {
            // Stopped while the saved point was taken: the agent was never asked.
            self.finish(TurnStatus::Interrupted, None).await;
            return;
        }

        match self.ensure_session(&thread).await {
            Started::Ready => {}
            Started::Failed(why) => {
                self.fail_turn(why).await;
                return;
            }
            Started::Stopped => {
                self.finish(TurnStatus::Interrupted, None).await;
                return;
            }
        }
        let Some(session) = self.live.as_ref().map(|l| l.session.clone()) else {
            self.fail_turn("The agent's session ended before the message was sent.".into())
                .await;
            return;
        };
        // What helpers did for the person while this agent was not there, told once.
        // A command of the agent's own (`/compact`) is one only at the very start of a
        // message: nothing goes in front of it, and the notes wait for the next.
        let mut input = input;
        let command = is_command(&input);
        let notes = if command {
            Vec::new()
        } else {
            self.take_told().await
        };
        if !command && !waking {
            // They may be answering in their own words what waits as a card.
            if let Some(text) = crate::asks::still_open(&engine, &self.thread_id).await {
                input.insert(
                    0,
                    InputPart::Text {
                        text: format!("{text}\n\n"),
                    },
                );
            }
        }
        if !notes.is_empty() {
            input.insert(
                0,
                InputPart::Text {
                    text: notes.join("\n\n"),
                },
            );
        }
        // A coordinating agent goes by the person's preferences, shelf, playbooks and
        // skills from its first word, not only once it has read the map.
        // It is also given its own job in full here: an agent's program may keep only the
        // start of what a tool server says of itself.
        if command {
            // Compacting or clearing may take what it was told with it.
            self.brief_told = None;
        } else if crate::team::led(&engine, &thread).await {
            // What was used while nobody of the team worked is not the plan's.
            let busy = crate::team::working(&engine, &thread).await > 0;
            crate::plan_limit::look(&engine, &thread, busy).await;
            let hands_off = crate::team::hands_off(&engine, &thread).await;
            let mut brief = crate::brief::words(&engine, &thread.project_id, true, true).await;
            brief.push_str(&engine.plugins.words(&thread));
            brief.push_str(&crate::skills::words(&engine, &thread, true).await);
            let plans = crate::team::plans_mode(&engine, &thread).await;
            let now = format!("{hands_off} {plans:?}\n{brief}");
            if self.brief_told.as_deref() != Some(now.as_str()) {
                let goes_by = if brief.trim().is_empty() {
                    String::new()
                } else {
                    format!(
                        "\n\nWhat this project's team goes by, as it stands now; name what applies in a helper's task.\n{}",
                        brief.trim()
                    )
                };
                input.insert(
                    0,
                    InputPart::Text {
                        text: format!(
                            "[From the app, not the person. How you work in this project; go by it in this and every later turn.]\n{}{goes_by}\n[End of the app's note. The person's message follows.]\n\n",
                            crate::team::lead_instructions(hands_off, plans)
                        ),
                    },
                );
                self.brief_told = Some(now);
            }
        }
        let turn_input = TurnInput {
            parts: input,
            model: thread.model.clone(),
            effort: thread.effort,
            mode: thread.mode,
            access: self.access_for(&thread).await,
            rules: engine.rules_for(&thread).await,
            hooks: engine.hooks_for(&thread).await,
        };
        match timeout(engine.tuning.provider_call, session.start_turn(turn_input)).await {
            Ok(Ok(())) => engine.sessions.used(&self.thread_id, true),
            Ok(Err(e)) => {
                // Its program may be gone for good: the next message starts it afresh.
                self.close_session().await;
                self.brief_told = None;
                self.untold(notes).await;
                self.fail_turn(e.to_string()).await;
            }
            Err(_) => {
                self.close_session().await;
                self.brief_told = None;
                self.untold(notes).await;
                self.fail_turn("The agent did not take the message in time.".into())
                    .await;
            }
        }
        if let Some(state) = self.turn.as_mut() {
            state.last_event = Instant::now();
        }
    }

    /// The agent went to work without being sent anything: shown as a turn that says so, so
    /// that what it does is seen, can be stopped, and can ask.
    async fn begin_own_turn(&mut self) {
        if self.turn.is_some() {
            self.own_inside = true;
            return;
        }
        let engine = self.engine.clone();
        let Ok(thread) = engine.thread(&self.thread_id).await else {
            return;
        };
        let workspace = PathBuf::from(&thread.workspace.path);
        self.busy = Some(engine.busy.mark(&self.thread_id, &workspace).await);
        let turn = Turn {
            id: crate::util::new_id(),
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
            tracing::error!("thread {}: a turn was not stored: {e}", self.thread_id);
            return;
        }
        tracing::info!(
            "thread {}: the agent began a turn by itself",
            self.thread_id
        );
        let state = TurnState::new(turn, workspace);
        self.emit_turn(&state.turn);
        self.turn = Some(state);
        self.compacting = false;
        self.notice(
            "The agent went on by itself: something it was waiting for has happened.".into(),
        )
        .await;
        self.set_thread(|t| t.status = ThreadStatus::Running).await;
    }

    /// A chat of the browser side: there are no files to take a saved point of.
    async fn only_talks(&self) -> bool {
        matches!(self.engine.store.thread(&self.thread_id).await, Ok(Some(t)) if crate::web_chat::is_chat(&t))
    }

    /// Take the saved point before the turn, answering `threads.get` meanwhile. True when the
    /// turn was stopped while it was taken.
    async fn saved_point_before(&mut self, workspace: &Path) -> bool {
        let Some(turn_id) = self.turn.as_ref().map(|s| s.turn.id.clone()) else {
            return false;
        };
        if self.only_talks().await {
            return false;
        }
        let (engine, thread_id, workspace) = (
            self.engine.clone(),
            self.thread_id.clone(),
            workspace.to_path_buf(),
        );
        let (saved, stopped) = self
            .while_answering(async move {
                engine
                    .try_saved_point(&thread_id, &turn_id, &workspace, "Before the turn")
                    .await
            })
            .await;
        if stopped {
            return true;
        }
        let point = match saved {
            Ok(point) => {
                self.saved_point_problem = None;
                point
            }
            Err(e) => {
                // Said once per thread for each reason, not before every turn.
                let text = crate::saved::no_saved_point_notice(&e);
                if self.saved_point_problem.as_deref() != Some(text.as_str()) {
                    self.saved_point_problem = Some(text.clone());
                    self.notice(text).await;
                }
                return false;
            }
        };
        let notice = point.notice.clone();
        if let Some(state) = self.turn.as_mut() {
            state.turn.checkpoint_before = Some(point.id);
            let turn = state.turn.clone();
            self.save_turn(&turn).await;
            self.emit_turn(&turn);
        }
        if let Some(text) = notice {
            self.notice(text).await;
        }
        false
    }

    /// Run `work` (a saved point: git, which can take a while) while still answering what
    /// must not wait for it: `threads.get`'s snapshot at once; an interrupt or a stop is
    /// noted (the answer's second half is true) and answered; anything else waits its turn.
    async fn while_answering<F: std::future::Future>(&mut self, work: F) -> (F::Output, bool) {
        tokio::pin!(work);
        let mut stopped = false;
        loop {
            tokio::select! {
                out = &mut work => return (out, stopped),
                cmd = self.rx.recv(), if !stopped => match cmd {
                    Some(Cmd::Snapshot { reply }) => {
                        let _ = reply.send(self.snapshot());
                    }
                    Some(Cmd::Interrupt { reply }) => {
                        let _ = reply.send(Ok(()));
                        stopped = true;
                    }
                    Some(stop @ Cmd::Stop { .. }) => {
                        self.deferred.push_front(stop);
                        stopped = true;
                    }
                    Some(other) => self.deferred.push_back(other),
                    None => stopped = true,
                },
            }
        }
    }

    /// A notice from the engine on the running turn's timeline.
    async fn notice(&mut self, text: String) {
        if let Some(state) = &self.turn {
            let item = state.own_item(ItemStatus::Completed, None, ItemKind::Notice { text });
            self.store_new_item(item).await;
        }
    }

    /// Open a session if there is none. While the provider starts it, an interrupt or a
    /// stop is heard at once (the start is dropped); other commands wait until it is done.
    async fn ensure_session(&mut self, thread: &Thread) -> Started {
        if std::mem::take(&mut self.renew) && self.live.is_some() {
            self.close_session().await;
            self.brief_told = None;
        }
        if self.live.is_some() {
            return Started::Ready;
        }
        let engine = self.engine.clone();
        let Some(provider) = engine.providers.get(&thread.provider_id) else {
            return Started::Failed(format!(
                "The agent \"{}\" isn't available in this app.",
                thread.provider_id
            ));
        };
        let mut resume = match engine.store.resume_token(&self.thread_id).await {
            Ok(r) => r,
            Err(e) => return Started::Failed(e.to_string()),
        };
        // A side chat with no conversation of its own yet branches off its thread's, as that
        // one is now. A thread nothing was said in has nothing to branch off.
        let mut fork = false;
        if let (None, Some(parent)) = (&resume, &thread.side_of) {
            resume = engine.store.resume_token(parent).await.ok().flatten();
            fork = resume.is_some();
        }
        // A fork, or a conversation taken back to an earlier turn, starts from a place in
        // the session it names, not from that session's end.
        let resume_at = match (&resume, fork) {
            (Some(_), false) => engine.store.resume_at(&self.thread_id).await.ok().flatten(),
            _ => None,
        };
        // The tools for the preview, when the person has them on and the agent can take them.
        // A side chat is for answering, not for doing.
        let caps = provider.probe().await.capabilities;
        let wants_preview = thread.side_of.is_none()
            && thread.helper.is_none()
            && engine
                .store
                .settings()
                .await
                .map(|s| s.agent_preview)
                .unwrap_or(false)
            && caps.agent_preview;
        // The tool for handing work to the team, when there is a team to hand it to.
        let leads = caps.team_lead
            && crate::team::may_lead(thread)
            && !crate::team::team_for(&engine, thread).await.is_empty();
        // The project's map, for any agent that can be given the app's tools; and with it
        // the connectors the person set up for the project.
        let takes_tools = caps.agent_preview || caps.team_lead;
        // The app's browser, for any agent that can be given tools: helpers too, since
        // looking something up is work that gets handed over.
        let wants_browser = takes_tools
            && thread.side_of.is_none()
            && engine
                .store
                .settings()
                .await
                .map(|s| s.agent_browser)
                .unwrap_or(false);
        let connectors: Vec<_> = if takes_tools && thread.side_of.is_none() {
            crate::brief::connectors(&engine, &thread.project_id)
                .await
                .into_iter()
                .filter(|c| c.on)
                .collect()
        } else {
            Vec::new()
        };
        let plugins = match takes_tools {
            true => engine.plugins.given(thread),
            false => Vec::new(),
        };
        // The person's own tabs, for a chat beside them and for a project they are tied to.
        let chat = crate::web_chat::is_chat(thread);
        let placed = !chat && takes_tools && engine.placed.has(&self.thread_id);
        let talk_only = match chat {
            false => None,
            true => match crate::web_chat::instructions(&engine).await {
                Some(instructions) => Some(pp_provider::TalkOnly {
                    instructions,
                    kept: true,
                    search: true,
                }),
                None => {
                    return Started::Failed("The app could not write to its own folder.".into())
                }
            },
        };
        let mcp_config = engine
            .agent_preview
            .config_file(
                &engine,
                &self.thread_id,
                crate::agent_preview::Tools {
                    preview: wants_preview && !chat,
                    browser: wants_browser && !chat && !placed,
                    team: leads && !chat,
                    map: takes_tools && !chat,
                    chat,
                    tabs: placed,
                },
                &connectors,
                &plugins,
            )
            .await;
        let (sink, events) = mpsc::unbounded_channel();
        let loads = engine
            .project(&thread.project_id)
            .await
            .map(|p| p.setup.helper_loads)
            .unwrap_or_default();
        let config = SessionConfig {
            thread_id: self.thread_id.clone(),
            cwd: PathBuf::from(&thread.workspace.path),
            model: thread.model.clone(),
            effort: thread.effort,
            mode: thread.mode,
            access: self.access_for(&thread).await,
            resume,
            fork,
            resume_at,
            rules: engine.rules_for(&thread).await,
            hooks: engine.hooks_for(&thread).await,
            mcp_config,
            talk_only,
            helper: thread.helper.as_ref().map(|_| loads),
        };
        if let Some(me) = self.me.upgrade() {
            engine.sessions.opened(&self.thread_id, me);
        }
        let start = timeout(
            engine.tuning.session_start,
            provider.start_session(config, sink),
        );
        tokio::pin!(start);
        loop {
            tokio::select! {
                started = &mut start => {
                    return match started {
                        Ok(Ok(session)) => {
                            self.live = Some(Live {
                                session: Arc::from(session),
                                events,
                                idle_since: Instant::now(),
                            });
                            Started::Ready
                        }
                        Ok(Err(e)) => {
                            engine.sessions.closed(&self.thread_id);
                            Started::Failed(e.to_string())
                        }
                        Err(_) => {
                            engine.sessions.closed(&self.thread_id);
                            Started::Failed("The agent did not start in time.".into())
                        }
                    };
                }
                cmd = self.rx.recv() => match cmd {
                    Some(Cmd::Interrupt { reply }) => {
                        let _ = reply.send(Ok(()));
                        engine.sessions.closed(&self.thread_id);
                        return Started::Stopped;
                    }
                    Some(stop @ Cmd::Stop { .. }) => {
                        self.deferred.push_front(stop);
                        engine.sessions.closed(&self.thread_id);
                        return Started::Stopped;
                    }
                    None => {
                        engine.sessions.closed(&self.thread_id);
                        return Started::Stopped;
                    }
                    Some(Cmd::Snapshot { reply }) => {
                        let _ = reply.send(self.snapshot());
                    }
                    Some(other) => self.deferred.push_back(other),
                },
            }
        }
    }

    /// End the running turn with an error the person can read, shown on the timeline too.
    async fn fail_turn(&mut self, message: String) {
        if let Some(state) = &self.turn {
            let item = state.own_item(
                ItemStatus::Completed,
                None,
                ItemKind::Error {
                    message: message.clone(),
                },
            );
            self.store_new_item(item).await;
        }
        self.finish(TurnStatus::Failed, Some(message)).await;
    }

    /// End the running turn: whatever is unfinished is cancelled, the saved point after it is
    /// taken, the thread is told.
    async fn finish(&mut self, status: TurnStatus, error: Option<String>) {
        let Some(mut state) = self.turn.take() else {
            return;
        };
        self.setup = None;
        self.direct = None;
        let now = now_ms();
        let leftovers: Vec<Item> = state
            .open
            .drain()
            .map(|(_, o)| o.item)
            .chain(state.requests.drain().map(|(_, i)| i))
            .collect();
        for mut item in leftovers {
            item.status = ItemStatus::Cancelled;
            item.completed_at = Some(now);
            self.save_item(&item).await;
            self.emit_item(&item);
        }
        if !state.setup && !self.only_talks().await && is_dir(&state.workspace).await {
            let (engine, thread_id, turn_id, workspace) = (
                self.engine.clone(),
                self.thread_id.clone(),
                state.turn.id.clone(),
                state.workspace.clone(),
            );
            // The turn is ending either way: a stop or an interrupt meanwhile changes nothing.
            let (point, _) = self
                .while_answering(async move {
                    engine
                        .try_saved_point(&thread_id, &turn_id, &workspace, "After the turn")
                        .await
                })
                .await;
            if let Ok(point) = point {
                state.turn.checkpoint_after = Some(point.id);
                if let Some(text) = point.notice {
                    let item =
                        state.own_item(ItemStatus::Completed, None, ItemKind::Notice { text });
                    self.store_new_item(item).await;
                }
            }
        }
        // A plan whose last step is in does not just stop.
        if !state.setup && status == TurnStatus::Completed {
            if let Ok(thread) = self.engine.thread(&self.thread_id).await {
                if let Some(kind) = crate::done::due(&self.engine, &thread).await {
                    let item = state.own_item(ItemStatus::Completed, None, kind);
                    self.store_new_item(item).await;
                }
            }
        }
        // Helpers still working for this turn have nobody waiting for them any more.
        if !state.setup {
            let (engine, parent) = (self.engine.clone(), self.thread_id.clone());
            tokio::spawn(async move {
                // A coordinating agent's helpers work on after its turn: it is told when
                // they finish. Otherwise nobody waits for them any more.
                let leads = match engine.store.thread(&parent).await {
                    Ok(Some(thread)) => {
                        crate::limits::ask_soon(
                            &engine,
                            &thread.provider_id,
                            crate::limits::AFTER_WORK,
                        );
                        // The app a helper had started is of no use once it has answered.
                        if thread.helper.is_some() {
                            engine.runs.clear(&engine, &thread);
                            if status == TurnStatus::Completed {
                                crate::variants::run_ended(&engine, &thread).await;
                            }
                        }
                        crate::team::led(&engine, &thread).await
                    }
                    _ => false,
                };
                if !leads {
                    crate::team::stop_runs_of(&engine, &parent).await;
                }
                crate::team::tidy_copies(&engine, &parent).await;
            });
        }
        // The agent may have changed files: the git status the UI shows is read again now.
        pp_git::nudge(&state.workspace);
        state.turn.status = status;
        state.turn.completed_at = Some(now_ms());
        let secs = (now_ms() - state.turn.started_at) / 1000;
        match (&status, &error) {
            (TurnStatus::Failed, why) => tracing::warn!(
                "thread {}: turn failed after {secs} s: {}",
                self.thread_id,
                crate::redact::for_log(why.as_deref().unwrap_or("no reason given"), 500)
            ),
            _ => tracing::info!(
                "thread {}: turn ended {status:?} after {secs} s",
                self.thread_id
            ),
        }
        state.turn.error = error;
        self.save_turn(&state.turn).await;
        self.emit_turn(&state.turn);
        let usage = state.turn.usage.clone();
        self.set_thread(move |t| {
            t.status = if status == TurnStatus::Failed {
                ThreadStatus::Failed
            } else {
                ThreadStatus::Idle
            };
            t.unread = true;
            if usage.is_some() {
                t.usage = usage;
            }
        })
        .await;
        if let Some(live) = &mut self.live {
            live.idle_since = Instant::now();
            self.engine.sessions.used(&self.thread_id, false);
        }
        self.busy = None;
    }

    async fn interrupt(&mut self) -> Result<(), ApiError> {
        let grace = self.engine.tuning.interrupt_grace;
        let Some(state) = self.turn.as_mut() else {
            return Ok(());
        };
        if state.setup {
            // Dropping the run ends the command and everything it started.
            self.setup = None;
            self.finish(TurnStatus::Interrupted, None).await;
            return Ok(());
        }
        if state.direct {
            self.stop_direct().await;
            return Ok(());
        }
        if state.interrupt_deadline.is_some() {
            return Ok(());
        }
        state.interrupt_deadline = Some(Instant::now() + grace);
        let Some(session) = self.live.as_ref().map(|l| l.session.clone()) else {
            self.finish(TurnStatus::Interrupted, None).await;
            return Ok(());
        };
        match timeout(grace, session.interrupt()).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => tracing::warn!("thread {}: interrupt refused: {e}", self.thread_id),
            Err(_) => tracing::warn!("thread {}: interrupt not answered", self.thread_id),
        }
        Ok(())
    }

    /// `remember` is false when the app answers by itself from what the team was already
    /// allowed: such an answer never allows the team anything more.
    async fn respond(
        &mut self,
        request_id: &str,
        response: Response,
        remember: bool,
    ) -> Result<(), ApiError> {
        self.respond_as(request_id, response, remember, false).await
    }

    /// `by_app`: a no that is the app's own, not the person's. The agent is told why and
    /// goes on; no message follows it.
    async fn respond_as(
        &mut self,
        request_id: &str,
        response: Response,
        remember: bool,
        by_app: bool,
    ) -> Result<(), ApiError> {
        let not_open = || ApiError::conflict("That question isn't waiting for an answer any more.");
        let open = self
            .turn
            .as_ref()
            .and_then(|s| s.requests.get(request_id))
            .ok_or_else(not_open)?;
        let matches = matches!(
            (&open.kind, &response),
            (ItemKind::Approval { .. }, Response::Decision(_))
                | (ItemKind::Question { .. }, Response::Answers(_))
        );
        if !matches {
            return Err(ApiError::invalid(match response {
                Response::Decision(_) => "That is a question, not a request for approval.",
                Response::Answers(_) => "That is a request for approval, not a question.",
            }));
        }
        let plan_accepted = matches!(
            (&open.kind, &response),
            (
                ItemKind::Approval {
                    request: pp_protocol::timeline::ApprovalRequest::Plan { .. },
                    ..
                },
                Response::Decision(d),
            ) if !matches!(d, ApprovalDecision::Deny { .. })
        );
        // "Always, for the team" is the app's own to remember: the agent is told yes.
        let for_team = match (&open.kind, &response) {
            (
                ItemKind::Approval { request, .. },
                Response::Decision(ApprovalDecision::ApproveForTeam),
            ) if remember => Some(request.clone()),
            _ => None,
        };
        let session = self
            .live
            .as_ref()
            .map(|l| l.session.clone())
            .ok_or_else(not_open)?;
        // One of the app's own is answered here, and the agent hears of it from what it asked.
        let own = self
            .turn
            .as_mut()
            .and_then(|s| s.own_requests.remove(request_id));
        let is_own = own.is_some();
        let call = match &response {
            Response::Decision(d) if is_own => {
                if let Some(tx) = own {
                    let _ = tx.send(d.clone());
                }
                Ok(Ok(()))
            }
            Response::Decision(ApprovalDecision::Deny { message: Some(why) }) if by_app => {
                timeout(
                    self.engine.tuning.provider_call,
                    session.refuse(request_id, why),
                )
                .await
            }
            Response::Decision(d) => {
                let told = match d {
                    ApprovalDecision::ApproveForTeam => ApprovalDecision::Approve,
                    other => other.clone(),
                };
                timeout(
                    self.engine.tuning.provider_call,
                    session.approve(request_id, told),
                )
                .await
            }
            Response::Answers(a) => {
                timeout(
                    self.engine.tuning.provider_call,
                    session.answer(request_id, a.clone()),
                )
                .await
            }
        };
        match call {
            Ok(Ok(())) => {}
            Ok(Err(e)) => return Err(e.into()),
            Err(_) => {
                return Err(ApiError::internal(
                    "The agent did not take the answer in time. Try again.",
                ))
            }
        }
        // A note typed with a denial, for an agent that only trusts what the person sends as
        // a message: it goes into the running turn if the agent can take it there, and
        // otherwise waits its turn like any other message.
        if let Response::Decision(ApprovalDecision::Deny {
            message: Some(note),
        }) = &response
        {
            let note = note.trim();
            if !is_own && !by_app && !note.is_empty() && session.denial_note_needs_a_message() {
                let parts = vec![pp_protocol::timeline::InputPart::Text {
                    text: note.to_owned(),
                }];
                if self.try_steer(&parts).await.is_none() {
                    if let Err(e) = self.enqueue(crate::util::new_id(), parts).await {
                        tracing::error!(
                            "thread {}: the note with a denial was not queued: {e}",
                            self.thread_id
                        );
                    }
                }
            }
        }
        let granted = match &for_team {
            Some(request) => self.grant_team(request).await,
            None => None,
        };
        if plan_accepted {
            // The agent has left plan mode to carry the plan out: the thread says so, or
            // the next turn would put the agent back in plan mode.
            self.set_thread(|t| t.mode = pp_protocol::Mode::Build).await;
        }
        let Some(state) = self.turn.as_mut() else {
            return Ok(());
        };
        // The agent was waiting on the person until now: the silence starts again here.
        state.last_event = Instant::now();
        let Some(mut item) = state.requests.remove(request_id) else {
            return Ok(());
        };
        let none_left = state.requests.is_empty();
        item.completed_at = Some(now_ms());
        match (&mut item.kind, response) {
            (ItemKind::Approval { decision, .. }, Response::Decision(d)) => {
                item.status = if matches!(d, ApprovalDecision::Deny { .. }) {
                    ItemStatus::Cancelled
                } else {
                    ItemStatus::Completed
                };
                *decision = Some(d);
            }
            (ItemKind::Question { answers, .. }, Response::Answers(a)) => {
                item.status = ItemStatus::Completed;
                *answers = Some(a);
            }
            _ => {}
        }
        self.save_item(&item).await;
        self.emit_item(&item);
        // What the team may do from now on, said once where it was allowed.
        if let Some(text) = granted {
            if let Some(state) = self.turn.as_ref() {
                let notice = state.own_item(ItemStatus::Completed, None, ItemKind::Notice { text });
                self.store_new_item(notice).await;
            }
        }
        if none_left {
            self.set_thread(|t| t.status = ThreadStatus::Running).await;
        }
        Ok(())
    }

    // ---- what the provider sends ----------------------------------------------------------

    async fn on_event(&mut self, event: AgentEvent) {
        if let Some(live) = &mut self.live {
            live.idle_since = Instant::now();
        }
        if let Some(state) = &mut self.turn {
            state.last_event = Instant::now();
        }
        match event {
            AgentEvent::SessionStarted { resume, .. } => {
                if let Some(token) = resume {
                    // The session's own conversation from here on: it is continued from
                    // its end, wherever it was started from.
                    let kept = self
                        .engine
                        .store
                        .set_resume_token(&self.thread_id, Some(token))
                        .await;
                    let cleared = self.engine.store.set_resume_at(&self.thread_id, None).await;
                    if let Err(e) = kept.and(cleared) {
                        tracing::error!("thread {}: resume token not kept: {e}", self.thread_id);
                    }
                }
            }
            AgentEvent::TurnStarted => self.begin_own_turn().await,
            AgentEvent::ItemStarted { mut item } => {
                self.count_goal_checks_on(&mut item).await;
                self.item_changed(item, false).await
            }
            AgentEvent::ItemUpdated { item } => self.item_changed(item, false).await,
            AgentEvent::ItemCompleted { mut item } => {
                self.count_goal_checks_on(&mut item).await;
                // News of the goal: the thread carries how it stands, so the app can show
                // it without reading the timeline.
                if let ItemKind::Goal {
                    condition,
                    state,
                    round,
                    detail,
                } = &item.kind
                {
                    use pp_protocol::timeline::GoalState;
                    let goal = (*state != GoalState::Cleared).then(|| {
                        pp_protocol::api::threads::ThreadGoal {
                            condition: condition.clone(),
                            state: *state,
                            rounds: match state {
                                GoalState::NotYet | GoalState::Paused => round.unwrap_or(0),
                                GoalState::Met => round.unwrap_or(1).saturating_sub(1),
                                _ => 0,
                            },
                            detail: detail.clone(),
                        }
                    });
                    self.set_thread(move |t| t.goal = goal).await;
                }
                self.item_changed(item, true).await
            }
            AgentEvent::ItemDelta {
                item_id,
                field,
                text,
            } => self.item_delta(&item_id, field, text).await,
            AgentEvent::ApprovalRequested {
                request_id,
                parent_id,
                request,
            } => {
                // What the person allowed the whole team is not asked again: it is
                // answered here, and shown as answered.
                let thread = self.engine.thread(&self.thread_id).await.ok();
                // An agent that works while nobody is there gets a yes or a no at once.
                let alone = match &thread {
                    Some(thread) => {
                        let place = self.place().await;
                        crate::jobs::answer(&self.engine, thread, &request, place.as_ref()).await
                    }
                    None => None,
                };
                let mut covered = match alone {
                    Some(yes) => yes,
                    None => self.team_allows(&request).await,
                };
                // An agent that takes no permission rules asks about the app's own tools
                // too: those are answered for the person, as the rules would have.
                let mut refused = alone == Some(false);
                if let (Some(thread), None) = (&thread, alone) {
                    covered = covered
                        || crate::team::own_tool_allowed(&self.engine, thread, &request).await;
                    // Full access means never asking. An agent whose turn began before
                    // the person chose it still asks, and so does one that coordinates and
                    // was started asking so that its own edits can be refused: it is
                    // answered for them.
                    covered = covered
                        || (self.access_meant(thread).await == pp_protocol::Access::FullAccess
                            && !matches!(
                                request,
                                pp_protocol::timeline::ApprovalRequest::Plan { .. }
                            ));
                    // And one that coordinates is kept from changing files itself.
                    refused = matches!(
                        request,
                        pp_protocol::timeline::ApprovalRequest::FileChange { .. }
                    ) && self.rules_not_taken(thread).await
                        && crate::team::hands_off(&self.engine, thread).await;
                }
                let covered = covered && !refused;
                let kind = ItemKind::Approval {
                    request_id: request_id.clone(),
                    request,
                    decision: None,
                };
                self.request_opened(request_id.clone(), parent_id, kind, covered || refused)
                    .await;
                if refused {
                    let no = Response::Decision(ApprovalDecision::Deny {
                        message: Some(
                            if alone.is_some() {
                                crate::jobs::NOBODY
                            } else {
                                crate::team::LEAD_EDIT_REFUSED
                            }
                            .to_owned(),
                        ),
                    });
                    if let Err(e) = self.respond_as(&request_id, no, false, true).await {
                        tracing::warn!(
                            "thread {}: a coordinator's own edit could not be refused: {}",
                            self.thread_id,
                            e.message
                        );
                        self.set_thread(|t| t.status = ThreadStatus::NeedsYou).await;
                    }
                } else if covered {
                    let yes = Response::Decision(ApprovalDecision::ApproveForTeam);
                    if let Err(e) = self.respond(&request_id, yes, false).await {
                        tracing::warn!(
                            "thread {}: a request the team is allowed could not be answered: {}",
                            self.thread_id,
                            e.message
                        );
                        self.set_thread(|t| t.status = ThreadStatus::NeedsYou).await;
                    }
                }
            }
            AgentEvent::QuestionAsked {
                request_id,
                parent_id,
                questions,
            } => {
                let alone = self.engine.jobs.is_at_work(&self.thread_id);
                let answers = questions
                    .iter()
                    .map(|q| Answer {
                        question_id: q.id.clone(),
                        values: vec![crate::jobs::NOBODY.to_owned()],
                    })
                    .collect();
                let kind = ItemKind::Question {
                    request_id: request_id.clone(),
                    questions,
                    answers: None,
                };
                self.request_opened(request_id.clone(), parent_id, kind, alone)
                    .await;
                if alone {
                    let no = Response::Answers(answers);
                    if let Err(e) = self.respond(&request_id, no, false).await {
                        tracing::warn!(
                            "thread {}: a question nobody is there for stays open: {}",
                            self.thread_id,
                            e.message
                        );
                        self.set_thread(|t| t.status = ThreadStatus::NeedsYou).await;
                    }
                }
            }
            AgentEvent::RequestWithdrawn { request_id } => {
                self.request_withdrawn(&request_id).await;
            }
            AgentEvent::Mark { mark } => {
                // Kept with the turn, beside the session it is a place in.
                if let Some(turn_id) = self.turn.as_ref().map(|t| t.turn.id.clone()) {
                    let session = self.engine.store.resume_token(&self.thread_id).await;
                    if let Ok(Some(session)) = session {
                        if let Err(e) = self
                            .engine
                            .store
                            .set_turn_mark(&turn_id, &session, &mark)
                            .await
                        {
                            tracing::error!(
                                "thread {}: a turn's place not kept: {e}",
                                self.thread_id
                            );
                        }
                    }
                }
            }
            AgentEvent::Usage(usage) => {
                if let Some(state) = &mut self.turn {
                    state.turn.usage = Some(usage.clone());
                }
                self.set_thread(move |t| t.usage = Some(usage)).await;
            }
            AgentEvent::RateLimits(limits) => {
                crate::limits::said(&self.engine, &limits, false).await;
            }
            // The end of what the agent had begun by itself just before the running turn's
            // message reached it: the turn goes on.
            AgentEvent::TurnCompleted { .. } if std::mem::take(&mut self.own_inside) => {}
            AgentEvent::TurnCompleted { outcome } => {
                let (status, error) = match outcome {
                    TurnOutcome::Completed => (TurnStatus::Completed, None),
                    TurnOutcome::Interrupted => (TurnStatus::Interrupted, None),
                    TurnOutcome::Failed { message } => (TurnStatus::Failed, Some(message)),
                };
                self.finish(status, error).await;
            }
            AgentEvent::Closed { error } => {
                self.live = None;
                self.own_inside = false;
                self.engine.sessions.closed(&self.thread_id);
                let stopping = self
                    .turn
                    .as_ref()
                    .filter(|s| !s.sessionless())
                    .map(|s| s.interrupt_deadline.is_some());
                match stopping {
                    None => {
                        if let Some(e) = error {
                            tracing::info!(
                                "thread {}: the agent ended: {}",
                                self.thread_id,
                                crate::redact::for_log(&e, 500)
                            );
                        }
                    }
                    Some(true) => self.finish(TurnStatus::Interrupted, None).await,
                    Some(false) => {
                        let why = error.unwrap_or_else(|| "The agent stopped unexpectedly.".into());
                        self.fail_turn(why).await;
                    }
                }
            }
        }
    }

    /// An agent counts a goal's checks from when its program started. A goal can outlive
    /// the program (the app was closed and opened again), and its checks are then counted
    /// on from what the thread remembers, so the fourth check is not called the first.
    async fn count_goal_checks_on(&self, item: &mut AgentItem) {
        use pp_protocol::timeline::GoalState;
        let ItemKind::Goal {
            condition,
            state,
            round,
            ..
        } = &mut item.kind
        else {
            return;
        };
        if !matches!(
            state,
            GoalState::NotYet | GoalState::Paused | GoalState::Met
        ) {
            return;
        }
        let Ok(thread) = self.engine.thread(&self.thread_id).await else {
            return;
        };
        let Some(known) = thread
            .goal
            .filter(|g| g.state.is_open() && g.condition == *condition)
        else {
            return;
        };
        let said = round.unwrap_or(0);
        let counted = match state {
            // A pause is said of the checks so far; a check or the meeting is one more.
            GoalState::Paused => known.rounds.max(said),
            _ if said <= known.rounds => known.rounds + 1,
            _ => said,
        };
        *round = Some(counted);
    }

    async fn item_changed(&mut self, agent: AgentItem, completed: bool) {
        let Some(state) = self.turn.as_mut() else {
            tracing::warn!(
                "thread {}: an item came with no turn running; dropped",
                self.thread_id
            );
            return;
        };
        let mut status = agent.status;
        if completed && status == ItemStatus::InProgress {
            status = ItemStatus::Completed;
        }
        if let Some(open) = state.open.get_mut(&agent.id) {
            open.item.kind = agent.kind;
            open.item.status = status;
            if agent.parent_id.is_some() {
                open.item.parent_id = state
                    .ids
                    .get(agent.parent_id.as_deref().unwrap_or_default())
                    .cloned();
            }
            if finished(status) {
                open.item.completed_at = Some(now_ms());
            }
            open.dirty = false;
            open.saved_at = Instant::now();
            let item = open.item.clone();
            if finished(status) {
                state.open.remove(&agent.id);
            }
            self.save_item(&item).await;
            self.emit_item(&item);
            self.after_item(&item).await;
            return;
        }
        if let Some(engine_id) = state.ids.get(&agent.id).cloned() {
            // An item that already finished, changed again.
            match self.engine.store.item(&engine_id).await {
                Ok(Some(mut item)) => {
                    item.kind = agent.kind;
                    item.status = status;
                    self.save_item(&item).await;
                    self.emit_item(&item);
                }
                Ok(None) => {}
                Err(e) => tracing::error!("thread {}: item not read: {e}", self.thread_id),
            }
            return;
        }
        let agent = AgentItem { status, ..agent };
        let item = state.new_item(&agent);
        let agent_id = agent.id;
        if let Some(stored) = self.store_new_item(item).await {
            if finished(stored.status) {
                self.after_item(&stored).await;
            } else if let Some(state) = self.turn.as_mut() {
                state.open.insert(
                    agent_id,
                    Open {
                        item: stored,
                        dirty: false,
                        saved_at: Instant::now(),
                    },
                );
            }
        }
    }

    /// A finished item that the person said or the agent answered updates the preview.
    async fn after_item(&mut self, item: &Item) {
        if !finished(item.status) {
            return;
        }
        if let Some(preview) = spoken(&item.kind).and_then(preview_from) {
            self.set_thread(move |t| t.preview = Some(preview)).await;
        }
    }

    async fn item_delta(&mut self, agent_id: &str, field: DeltaField, text: String) {
        let flush = self.engine.tuning.delta_flush;
        let Some(open) = self.turn.as_mut().and_then(|s| s.open.get_mut(agent_id)) else {
            tracing::debug!(
                "thread {}: text for an item that is not open",
                self.thread_id
            );
            return;
        };
        if !append_delta(&mut open.item.kind, field, &text) {
            tracing::warn!(
                "thread {}: text for a field the item does not have; dropped",
                self.thread_id
            );
            return;
        }
        open.dirty = true;
        let event = ThreadItemDeltaEvent {
            thread_id: self.thread_id.clone(),
            item_id: open.item.id.clone(),
            field,
            text,
        };
        let due = (open.saved_at.elapsed() >= flush).then(|| {
            open.dirty = false;
            open.saved_at = Instant::now();
            open.item.clone()
        });
        self.engine.events.emit::<ThreadItemDelta>(&event);
        if let Some(item) = due {
            self.save_item(&item).await;
        }
    }

    /// Whether the thread's agent takes no permission rules from the app (it asks the
    /// person about everything its own settings make it ask about).
    async fn rules_not_taken(&self, thread: &Thread) -> bool {
        self.engine
            .providers
            .info(&thread.provider_id)
            .is_some_and(|i| !i.capabilities.permission_rules)
    }

    /// The access a thread's agent is started with. One that coordinates and takes no
    /// permission rules asks before every change, so that the app can refuse its own edits.
    async fn access_for(&self, thread: &Thread) -> pp_protocol::Access {
        if self.rules_not_taken(thread).await && crate::team::hands_off(&self.engine, thread).await
        {
            return pp_protocol::Access::Supervised;
        }
        self.access_meant(thread).await
    }

    /// The access the person chose for a thread's agent, whatever it was started with.
    async fn access_meant(&self, thread: &Thread) -> pp_protocol::Access {
        // A helper may do what the thread it works for may do, as that is set now: the
        // person changes it in one place, where they talk, and it holds for the team.
        // Helpers that only look (a reviewer, a checker, the map's writer) stay as they are,
        // unless that is never to be asked at all: then they do not ask either.
        if let Some(helper) = &thread.helper {
            let only_looks = helper.name == "reviewer"
                || helper.name == crate::map::WRITER
                || helper.name == crate::issues::CHECKER;
            // Nor does it get to work without asking because the person lets the thread they
            // watch do so: this one works while nobody does.
            if self.engine.jobs.is_at_work(&thread.id) {
                return if only_looks {
                    thread.access
                } else {
                    pp_protocol::Access::AutoEdit
                };
            }
            if let Ok(Some(parent)) = self.engine.store.thread(&helper.of).await {
                if !only_looks || parent.access == pp_protocol::Access::FullAccess {
                    return parent.access;
                }
            }
        }
        thread.access
    }

    /// The thread whose team this thread belongs to: the one the person talks in.
    async fn team_root(&self) -> String {
        match self.engine.store.thread(&self.thread_id).await {
            Ok(Some(thread)) => thread
                .helper
                .map(|h| h.of)
                .unwrap_or_else(|| self.thread_id.clone()),
            _ => self.thread_id.clone(),
        }
    }

    /// Whether the person has allowed the team this request in advance.
    async fn team_allows(&self, request: &pp_protocol::timeline::ApprovalRequest) -> bool {
        let Some(place) = self.place().await else {
            return false;
        };
        let root = self.team_root().await;
        let mut grants = self.engine.store.grants(&root).await.unwrap_or_default();
        // A helper fixing a reported fault does the plain work of a fix unasked.
        if let Ok(thread) = self.engine.thread(&self.thread_id).await {
            grants.extend(crate::issues::fix_grants(&self.engine, &thread).await);
            grants.extend(crate::variants::make_grants(&self.engine, &thread).await);
            grants.extend(crate::team::review_grants(&self.engine, &thread).await);
            let access = self.access_meant(&thread).await;
            let app = self.engine.runs.url_of(&thread.id);
            if access != pp_protocol::Access::Supervised
                && crate::agent_preview::on_its_app(
                    request,
                    app.as_deref(),
                    self.engine.agent_preview.page_of(&thread.id).as_deref(),
                )
            {
                return true;
            }
            grants.extend(crate::team::everyday_grants(&self.engine, &thread, access).await);
        }
        crate::grants::covers(&grants, request, &place)
    }

    /// Where this thread's agent works, for judging what it may do unasked.
    async fn place(&self) -> Option<crate::grants::Place> {
        let thread = self.engine.thread(&self.thread_id).await.ok()?;
        let project = self.engine.project(&thread.project_id).await.ok();
        Some(crate::grants::Place::new(
            std::path::Path::new(&thread.workspace.path),
            project.as_ref().map(|p| std::path::Path::new(&p.path)),
            &thread.provider_id,
        ))
    }

    /// Keep what an "always, for the team" answer allows. Answers the sentence for the
    /// timeline when something new was allowed or nothing could be; None when it was all
    /// allowed already.
    async fn grant_team(&self, request: &pp_protocol::timeline::ApprovalRequest) -> Option<String> {
        let more = crate::grants::from_request(request);
        if more.is_empty() {
            return Some(
                "Approved this once. It cannot be allowed in advance, so the team asks about it each time."
                    .into(),
            );
        }
        let root = self.team_root().await;
        let have = self.engine.store.grants(&root).await.unwrap_or_default();
        let new: Vec<String> = more
            .iter()
            .filter(|g| !have.contains(g))
            .map(|g| crate::grants::words(g))
            .collect();
        if new.is_empty() {
            return None;
        }
        let all = crate::grants::add(&have, &more);
        if let Err(e) = self.engine.store.set_grants(&root, &all).await {
            tracing::error!("thread {root}: the team's grants were not kept: {e}");
            return None;
        }
        let asks = match self.place().await {
            Some(place) => crate::grants::covers(&all, request, &place),
            None => false,
        };
        Some(format!(
            "From now on the team does not ask before: {}.{}",
            new.join(", "),
            if asks {
                ""
            } else {
                " What was asked here is not covered by that (it reaches outside the agent's folder, or cannot be allowed in advance) and still asks."
            }
        ))
    }

    async fn ask_here(
        &mut self,
        request: pp_protocol::timeline::ApprovalRequest,
        always: bool,
        reply: oneshot::Sender<ApprovalDecision>,
    ) {
        if self.turn.is_none() || self.live.is_none() {
            return;
        }
        let Ok(thread) = self.engine.thread(&self.thread_id).await else {
            return;
        };
        let free = !always && self.access_meant(&thread).await == pp_protocol::Access::FullAccess;
        if free || self.team_allows(&request).await {
            let _ = reply.send(ApprovalDecision::Approve);
            return;
        }
        let id = crate::util::new_id();
        let kind = ItemKind::Approval {
            request_id: id.clone(),
            request,
            decision: None,
        };
        if let Some(state) = self.turn.as_mut() {
            state.own_requests.insert(id.clone(), reply);
        }
        self.request_opened(id, None, kind, false).await;
    }

    async fn request_opened(
        &mut self,
        request_id: String,
        parent_id: Option<String>,
        kind: ItemKind,
        // Answered at once by the app: the thread does not wait for the person.
        answered: bool,
    ) {
        let Some(state) = self.turn.as_ref() else {
            tracing::warn!(
                "thread {}: a request came with no turn running; dropped",
                self.thread_id
            );
            return;
        };
        let parent = state.parent(parent_id.as_deref());
        let item = state.own_item(ItemStatus::InProgress, parent, kind);
        if let Some(stored) = self.store_new_item(item).await {
            if let Some(state) = self.turn.as_mut() {
                state.requests.insert(request_id, stored);
            }
            if !answered {
                self.set_thread(|t| t.status = ThreadStatus::NeedsYou).await;
            }
        }
    }

    /// The agent no longer waits for this answer: the question is closed unanswered, and the
    /// thread stops waiting for the person when it was the last one.
    async fn request_withdrawn(&mut self, request_id: &str) {
        let Some(state) = self.turn.as_mut() else {
            return;
        };
        let Some(mut item) = state.requests.remove(request_id) else {
            return;
        };
        let none_left = state.requests.is_empty();
        item.completed_at = Some(now_ms());
        item.status = ItemStatus::Cancelled;
        self.save_item(&item).await;
        self.emit_item(&item);
        if none_left {
            self.set_thread(|t| t.status = ThreadStatus::Running).await;
        }
    }

    // ---- clocks ---------------------------------------------------------------------------

    async fn tick(&mut self) {
        // The agent gave up waiting for something the app asks about: nothing comes of a yes.
        let given_up: Vec<String> = self
            .turn
            .iter()
            .flat_map(|s| &s.own_requests)
            .filter(|(_, tx)| tx.is_closed())
            .map(|(id, _)| id.clone())
            .collect();
        for id in given_up {
            if let Some(state) = self.turn.as_mut() {
                state.own_requests.remove(&id);
            }
            self.request_withdrawn(&id).await;
        }

        let late = self
            .turn
            .as_ref()
            .and_then(|s| s.interrupt_deadline)
            .is_some_and(|d| Instant::now() >= d);
        if late {
            tracing::warn!(
                "thread {}: the agent did not stop in time; closing its session",
                self.thread_id
            );
            self.close_session().await;
            self.finish(TurnStatus::Interrupted, None).await;
        }

        let silent = self.engine.tuning.silent_turn;
        let gone_quiet = self.turn.as_ref().is_some_and(|s| {
            !s.sessionless()
                && s.interrupt_deadline.is_none()
                && s.requests.is_empty()
                && s.last_event.elapsed() >= silent
        });
        if gone_quiet {
            tracing::warn!(
                "thread {}: the agent sent nothing for {}; ending the turn",
                self.thread_id,
                spoken_duration(silent)
            );
            self.close_session().await;
            self.fail_turn(format!(
                "The agent sent nothing for {}, so the turn was stopped. Send the message \
                 again to try once more.",
                spoken_duration(silent)
            ))
            .await;
        }

        let flush = self.engine.tuning.delta_flush;
        let mut due = Vec::new();
        if let Some(state) = self.turn.as_mut() {
            for id in state.due(flush) {
                if let Some(open) = state.open.get_mut(&id) {
                    open.dirty = false;
                    open.saved_at = Instant::now();
                    due.push(open.item.clone());
                }
            }
        }
        for item in due {
            self.save_item(&item).await;
        }

        let idle = self.engine.tuning.idle_session;
        if self.turn.is_none()
            && self
                .live
                .as_ref()
                .is_some_and(|l| l.idle_since.elapsed() >= idle)
        {
            tracing::info!("thread {}: closing its idle session", self.thread_id);
            self.close_session().await;
        }
    }

    // ---- ending ---------------------------------------------------------------------------

    async fn close_session(&mut self) {
        if let Some(live) = self.live.take() {
            if timeout(CLOSE_LIMIT, live.session.close()).await.is_err() {
                tracing::warn!("thread {}: the agent did not close in time", self.thread_id);
            }
            self.engine.sessions.closed(&self.thread_id);
        }
    }

    /// The engine is stopping or the thread is going: stop the turn (giving the provider its
    /// grace to end it), close the session.
    async fn shutdown(&mut self) {
        // A setup command ends with its run; so does the wait for a helper.
        self.setup = None;
        self.direct = None;
        let grace = self.engine.tuning.interrupt_grace;
        if let Some(state) = self.turn.as_mut() {
            state.interrupt_deadline = Some(Instant::now());
            if let Some(session) = self.live.as_ref().map(|l| l.session.clone()) {
                let _ = timeout(grace, session.interrupt()).await;
                let deadline = tokio::time::Instant::now() + grace;
                while self.turn.is_some() {
                    let Some(live) = self.live.as_mut() else {
                        break;
                    };
                    match tokio::time::timeout_at(deadline, live.events.recv()).await {
                        Ok(Some(event)) => self.on_event(event).await,
                        Ok(None) => self.on_event(AgentEvent::Closed { error: None }).await,
                        Err(_) => break,
                    }
                }
            }
        }
        self.close_session().await;
        self.finish(TurnStatus::Interrupted, None).await;
    }

    // ---- store and events -----------------------------------------------------------------

    /// Store a new item (its `seq` is given here) and tell the UI. `None` if it could not be
    /// stored.
    async fn store_new_item(&mut self, item: Item) -> Option<Item> {
        match self.engine.store.insert_item(&item).await {
            Ok(stored) => {
                self.emit_item(&stored);
                Some(stored)
            }
            Err(e) => {
                tracing::error!("thread {}: item not stored: {e}", self.thread_id);
                None
            }
        }
    }

    async fn save_item(&self, item: &Item) {
        if let Err(e) = self.engine.store.update_item(item).await {
            tracing::error!("thread {}: item not saved: {e}", self.thread_id);
        }
    }

    async fn save_turn(&self, turn: &Turn) {
        if let Err(e) = self.engine.store.update_turn(turn).await {
            tracing::error!("thread {}: turn not saved: {e}", self.thread_id);
        }
    }

    fn emit_item(&self, item: &Item) {
        self.engine.events.emit::<ThreadItem>(&ThreadItemEvent {
            thread_id: self.thread_id.clone(),
            item: item.clone(),
        });
    }

    fn emit_turn(&self, turn: &Turn) {
        self.engine.events.emit::<ThreadTurn>(&ThreadTurnEvent {
            thread_id: self.thread_id.clone(),
            turn: turn.clone(),
        });
    }

    async fn set_thread<F>(&self, change: F)
    where
        F: FnOnce(&mut Thread) + Send + 'static,
    {
        if let Err(e) = self.engine.change_thread(&self.thread_id, change).await {
            tracing::error!("thread {}: not saved: {e}", self.thread_id);
        }
    }
}

enum Response {
    Decision(ApprovalDecision),
    Answers(Vec<Answer>),
}
/// Whether a message is a command to the agent's own program (`/compact`, `/review x`), not
/// a path that starts with a slash.
fn is_command(input: &[InputPart]) -> bool {
    let Some(InputPart::Text { text }) = input.first() else {
        return false;
    };
    text.strip_prefix('/')
        .and_then(|rest| rest.split_whitespace().next())
        .is_some_and(|word| {
            word.starts_with(|c: char| c.is_ascii_alphabetic()) && !word.contains(['/', '\\'])
        })
}
