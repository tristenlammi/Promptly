//! One conversation: one long-lived `claude` process speaking stream-json both ways.
//!
//! The process is started in `start_session` and answers an `initialize` control request
//! before the session is handed out. A reader task feeds every line to the [`Translator`]
//! and sends what it makes to the sink, holding the translator's lock while it does, so
//! events leave in order and nothing follows `Closed`. Settings change between turns
//! through `set_model` and `set_permission_mode`; an effort change restarts the program with
//! `--resume` (Claude Code 2.1.332 has no control request for effort), and so does raising
//! access to full in a program that was started without `--allow-dangerously-skip-permissions`
//! (see `Launch::allow_bypass`).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, Weak};
use std::time::{Duration, Instant};

use pp_protocol::timeline::{Answer, ApprovalDecision, ApprovalRequest};
use pp_protocol::{Access, Mode};
use pp_provider::process::{Child, JsonLines, LineWriter, SpawnOptions};
use pp_provider::{AgentEvent, AgentSession, EventSink, ProviderError, TurnInput, TurnOutcome};
use serde_json::{json, Value};
use tokio::process::{ChildStdin, ChildStdout};
use tokio::sync::{oneshot, Mutex};

use crate::settings::{self, Launch};
use crate::text::workspace_path;
use crate::translate::{
    answer_reply, decision_reply, is_unknown_conversation, refusal, write_changes, Pending,
    Translator,
};

/// How long the program may take to start and answer `initialize`.
const START_WAIT: Duration = Duration::from_secs(45);
/// How long a control request (set model, set mode, interrupt) may take to be answered.
const CONTROL_WAIT: Duration = Duration::from_secs(15);
/// After an interrupt, how long Claude Code gets to end the turn itself before it is ended
/// here.
/// How long a message waits for work Claude Code began by itself to end. Below the time the
/// engine gives a message to be taken.
const OWN_TURN_WAIT: std::time::Duration = std::time::Duration::from_secs(20);
const INTERRUPT_GRACE: Duration = Duration::from_secs(15);
/// How long a closing program gets to finish on its own before it is killed.
const CLOSE_GRACE: Duration = Duration::from_secs(3);
/// The largest file read to show what a `Write` will replace.
const WRITE_PREVIEW_LIMIT: u64 = 1024 * 1024;
/// The most control requests waiting for an answer at once.
const MAX_WAITING: usize = 100;

/// The words shown when a conversation to pick up again is gone.
pub const RESUME_LOST: &str = "Claude Code no longer has the earlier conversation, so this is a new one. The messages above are still here, but Claude does not remember them.";

struct ProcShared {
    responses: StdMutex<HashMap<String, oneshot::Sender<Value>>>,
    expected_exit: AtomicBool,
    unknown_conversation: AtomicBool,
}

#[derive(Clone)]
struct Proc {
    child: Arc<Child>,
    writer: LineWriter<ChildStdin>,
    shared: Arc<ProcShared>,
    generation: u64,
}

struct Slot {
    proc: Option<Proc>,
    launch: Launch,
    access: Access,
    generation: u64,
}

pub(crate) struct Inner {
    program: PathBuf,
    cwd: PathBuf,
    events: EventSink,
    tr: Mutex<Translator>,
    slot: StdMutex<Slot>,
    closed: AtomicBool,
    next_id: AtomicU64,
    started: Instant,
    thread_id: String,
}

enum StartError {
    UnknownConversation,
    UnknownOption,
    Failed(String),
}

/// The session handed to the engine.
pub struct ClaudeSession {
    inner: Arc<Inner>,
}

impl ClaudeSession {
    /// Start the program for `config` and wait until it has answered `initialize`.
    pub(crate) async fn start(
        program: PathBuf,
        config: pp_provider::SessionConfig,
        events: EventSink,
    ) -> Result<ClaudeSession, ProviderError> {
        let cwd_text = config.cwd.to_string_lossy().into_owned();
        let launch = Launch {
            model: config.model.clone(),
            effort: config.effort,
            permission_mode: settings::permission_mode(config.mode, config.access),
            resume: config.resume.clone(),
            fork: config.fork && config.resume.is_some(),
            resume_at: config.resume_at.clone().filter(|_| config.resume.is_some()),
            show_thinking: true,
            talk_only: config.talk_only.clone(),
            allow_bypass: config.access == Access::FullAccess,
            rules: config.rules.clone(),
            hooks: config.hooks.clone(),
            mcp_config: config.mcp_config.clone(),
            helper: config.helper.as_ref().map(|loads| {
                settings::lean(
                    loads,
                    crate::agents::user_config_dir().as_deref(),
                    &config.cwd,
                )
            }),
        };
        let inner = Arc::new(Inner {
            program,
            cwd: config.cwd.clone(),
            events,
            tr: Mutex::new(Translator::new(&cwd_text)),
            slot: StdMutex::new(Slot {
                proc: None,
                launch: launch.clone(),
                access: config.access,
                generation: 0,
            }),
            closed: AtomicBool::new(false),
            next_id: AtomicU64::new(1),
            started: Instant::now(),
            thread_id: config.thread_id.clone(),
        });
        inner.launch(launch).await?;
        Ok(ClaudeSession { inner })
    }
}

impl Inner {
    fn lock_slot(&self) -> std::sync::MutexGuard<'_, Slot> {
        match self.slot.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    fn current(&self) -> Option<Proc> {
        self.lock_slot().proc.clone()
    }

    fn emit(&self, events: Vec<AgentEvent>) {
        if self.closed.load(Ordering::SeqCst) {
            return;
        }
        for e in events {
            let _ = self.events.send(e);
        }
    }

    /// Start the program with `launch`, falling back when the conversation to resume is gone
    /// or the program refuses the thinking flag, and make it the current one.
    async fn launch(self: &Arc<Self>, mut launch: Launch) -> Result<(), ProviderError> {
        for _ in 0..3 {
            match self.spawn_proc(&launch).await {
                Ok(proc) => {
                    let mut slot = self.lock_slot();
                    slot.generation = proc.generation;
                    slot.proc = Some(proc);
                    slot.launch = launch;
                    return Ok(());
                }
                Err(StartError::UnknownConversation) if launch.resume.is_some() => {
                    tracing::info!(thread = %self.thread_id, "claude: the conversation to resume is gone; starting a new one");
                    launch.resume = None;
                    self.tr.lock().await.notice_next_turn(RESUME_LOST.into());
                }
                Err(StartError::UnknownOption) if launch.show_thinking => {
                    launch.show_thinking = false;
                }
                Err(StartError::UnknownConversation) | Err(StartError::UnknownOption) => {
                    return Err(ProviderError::Failed(
                        "Claude Code could not be started with this app's settings.".into(),
                    ))
                }
                Err(StartError::Failed(message)) => return Err(ProviderError::Failed(message)),
            }
        }
        Err(ProviderError::Failed(
            "Claude Code could not be started.".into(),
        ))
    }

    async fn spawn_proc(self: &Arc<Self>, launch: &Launch) -> Result<Proc, StartError> {
        let mut opts = crate::env::without_parent_session(
            SpawnOptions::new(&self.program)
                .args(settings::args(launch))
                .cwd(&self.cwd),
        );
        if launch.talk_only.is_some() {
            opts = crate::env::without_notes(opts);
        }
        if let Some(lean) = &launch.helper {
            opts = crate::env::for_helper(opts, lean.without_connectors);
        }
        let child = Arc::new(Child::spawn(opts).map_err(|e| StartError::Failed(e.to_string()))?);
        let lines = child
            .take_json_lines()
            .ok_or_else(|| StartError::Failed("Claude Code's output could not be read.".into()))?;
        let shared = Arc::new(ProcShared {
            responses: StdMutex::new(HashMap::new()),
            expected_exit: AtomicBool::new(false),
            unknown_conversation: AtomicBool::new(false),
        });
        let generation = self.next_id.fetch_add(1, Ordering::SeqCst);
        let proc = Proc {
            child: child.clone(),
            writer: child.writer(),
            shared: shared.clone(),
            generation,
        };
        tokio::spawn(read_lines(
            Arc::downgrade(self),
            lines,
            shared.clone(),
            proc.writer.clone(),
            generation,
        ));

        let init = self.control(
            &proc,
            json!({"subtype": "initialize", "hooks": null}),
            START_WAIT,
        );
        let outcome = tokio::select! {
            r = init => Some(r),
            _ = child.wait() => None,
        };
        match outcome {
            Some(Ok(_)) => Ok(proc),
            Some(Err(message)) => {
                shared.expected_exit.store(true, Ordering::SeqCst);
                child.kill();
                Err(StartError::Failed(format!(
                    "Claude Code did not finish starting: {message}"
                )))
            }
            None => {
                shared.expected_exit.store(true, Ordering::SeqCst);
                child.settle_stderr(Duration::from_secs(2)).await;
                let stderr = child.stderr_tail();
                if shared.unknown_conversation.load(Ordering::SeqCst)
                    || stderr.contains("No conversation found")
                {
                    return Err(StartError::UnknownConversation);
                }
                if stderr.contains("unknown option") && stderr.contains("thinking-display") {
                    return Err(StartError::UnknownOption);
                }
                Err(StartError::Failed(with_stderr(
                    "Claude Code stopped while starting.",
                    &stderr,
                )))
            }
        }
    }

    /// Send a control request and wait for its answer. `Err` holds a sentence.
    async fn control(&self, proc: &Proc, request: Value, wait: Duration) -> Result<Value, String> {
        let id = format!("pp-{}", self.next_id.fetch_add(1, Ordering::SeqCst));
        let (tx, rx) = oneshot::channel();
        {
            let mut waiting = match proc.shared.responses.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            if waiting.len() >= MAX_WAITING {
                return Err("too many requests are waiting for Claude Code.".into());
            }
            waiting.insert(id.clone(), tx);
        }
        let line = json!({"type": "control_request", "request_id": id, "request": request});
        if let Err(e) = proc.writer.send_json(&line).await {
            forget(&proc.shared, &id);
            return Err(e.to_string());
        }
        match tokio::time::timeout(wait, rx).await {
            Ok(Ok(response)) => {
                let r = response.get("response").cloned().unwrap_or(Value::Null);
                if r.get("subtype").and_then(Value::as_str) == Some("success") {
                    Ok(r.get("response").cloned().unwrap_or(Value::Null))
                } else {
                    Err(r
                        .get("error")
                        .and_then(Value::as_str)
                        .unwrap_or("Claude Code refused the request.")
                        .to_owned())
                }
            }
            Ok(Err(_)) => Err("Claude Code stopped before it answered.".into()),
            Err(_) => {
                forget(&proc.shared, &id);
                Err(format!(
                    "Claude Code did not answer within {} seconds.",
                    wait.as_secs()
                ))
            }
        }
    }

    /// One line from the program, while holding the translator so events stay in order.
    async fn handle_line(&self, v: Value, writer: &LineWriter<ChildStdin>) {
        let now = self.started.elapsed().as_millis() as u64;
        let mut tr = self.tr.lock().await;
        let mut step = tr.on_line(&v, now);
        for event in step.events.iter_mut() {
            if let AgentEvent::ApprovalRequested {
                request_id,
                request: ApprovalRequest::FileChange { changes, .. },
                ..
            } = event
            {
                if let Some(Pending::Permission {
                    tool_name, input, ..
                }) = tr.pending(request_id)
                {
                    if tool_name == "Write" {
                        if let Some(real) = self.write_preview(input, tr.cwd()).await {
                            *changes = real;
                        }
                    }
                }
            }
        }
        self.emit(step.events);
        drop(tr);
        for reply in step.replies {
            if let Err(e) = writer.send_json(&reply).await {
                tracing::warn!(thread = %self.thread_id, "claude: could not answer a request: {e}");
            }
        }
    }

    /// The real diff of a `Write` awaiting approval: the file it replaces, read if it is in
    /// the workspace and not too large.
    async fn write_preview(
        &self,
        input: &Value,
        cwd: &str,
    ) -> Option<Vec<pp_protocol::common::FileDiff>> {
        let raw = input.get("file_path").and_then(Value::as_str)?;
        let rel = workspace_path(cwd, raw);
        if rel.starts_with('/') || rel.contains(':') || rel.split('/').any(|p| p == "..") {
            return None;
        }
        let path = self.cwd.join(&rel);
        let old = match tokio::fs::metadata(&path).await {
            Ok(m) if m.is_file() && m.len() <= WRITE_PREVIEW_LIMIT => {
                Some(tokio::fs::read_to_string(&path).await.ok()?)
            }
            Ok(_) => return None,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return None,
        };
        Some(write_changes(input, cwd, old.as_deref()))
    }

    /// The current program ended without being asked to.
    async fn process_died(&self, generation: u64) {
        let child = {
            let mut slot = self.lock_slot();
            if slot.generation != generation {
                return;
            }
            slot.proc.take().map(|p| p.child)
        };
        let mut message = "Claude Code stopped unexpectedly.".to_owned();
        if let Some(child) = child {
            child.settle_stderr(Duration::from_secs(2)).await;
            message = with_stderr(&message, &child.stderr_tail());
        }
        tracing::warn!(thread = %self.thread_id, "claude: {message}");
        let mut tr = self.tr.lock().await;
        let events = tr.process_ended(Some(message));
        self.emit(events);
        self.closed.store(true, Ordering::SeqCst);
    }

    fn writer(&self) -> Result<Proc, ProviderError> {
        if self.closed.load(Ordering::SeqCst) {
            return Err(ProviderError::Failed(
                "This Claude Code session has ended. Start a new message to begin again.".into(),
            ));
        }
        self.current().ok_or_else(|| {
            ProviderError::Failed("Claude Code is not running for this conversation.".into())
        })
    }

    /// Stop the current program (expected), for a restart or a close.
    async fn stop_current(&self) {
        let proc = self.lock_slot().proc.take();
        if let Some(p) = proc {
            p.shared.expected_exit.store(true, Ordering::SeqCst);
            let _ = p.child.shutdown(CLOSE_GRACE).await;
        }
    }

    /// Bring the program in line with the turn's settings.
    async fn apply_settings(self: &Arc<Self>, input: &TurnInput) -> Result<(), ProviderError> {
        let (launch, generation) = {
            let mut slot = self.lock_slot();
            slot.access = input.access;
            (slot.launch.clone(), slot.generation)
        };
        let wanted_mode = settings::permission_mode(input.mode, input.access);

        if !launch.fits(input.effort, input.access, &input.rules) || launch.hooks != input.hooks {
            // Its own conversation once it has one; until then what it was started from.
            let own = self.tr.lock().await.session_id().map(str::to_owned);
            let (resume, fork, resume_at) = match own {
                Some(id) => (Some(id), false, None),
                None => (launch.resume.clone(), launch.fork, launch.resume_at.clone()),
            };
            self.stop_current().await;
            let next = Launch {
                model: input.model.clone(),
                effort: input.effort,
                permission_mode: wanted_mode,
                resume,
                fork,
                resume_at,
                show_thinking: launch.show_thinking,
                talk_only: launch.talk_only.clone(),
                allow_bypass: input.access == Access::FullAccess,
                rules: input.rules.clone(),
                hooks: input.hooks.clone(),
                mcp_config: launch.mcp_config.clone(),
                helper: launch.helper.clone(),
            };
            self.launch(next).await?;
            self.tr.lock().await.set_permission_mode(wanted_mode);
            return Ok(());
        }
        let proc = self.writer()?;
        if proc.generation != generation {
            return Err(ProviderError::Failed(
                "Claude Code was restarting; try again.".into(),
            ));
        }

        if input.model != launch.model {
            let model = match input.model.as_deref() {
                Some(m) if settings::is_model_name(m) => m,
                Some(m) => {
                    return Err(ProviderError::Failed(format!(
                        "{m:?} is not a model name Claude Code takes."
                    )))
                }
                None => "default",
            };
            self.control(
                &proc,
                json!({"subtype": "set_model", "model": model}),
                CONTROL_WAIT,
            )
            .await
            .map_err(|e| {
                ProviderError::Failed(format!(
                    "Claude Code could not switch to the model {model}: {e}"
                ))
            })?;
            self.lock_slot().launch.model = input.model.clone();
        }

        let current = self
            .tr
            .lock()
            .await
            .permission_mode()
            .map(str::to_owned)
            .unwrap_or_else(|| launch.permission_mode.to_owned());
        if current != wanted_mode {
            self.control(
                &proc,
                json!({"subtype": "set_permission_mode", "mode": wanted_mode}),
                CONTROL_WAIT,
            )
            .await
            .map_err(|e| {
                ProviderError::Failed(format!(
                    "Claude Code could not change how much it may do on its own: {e}"
                ))
            })?;
            self.tr.lock().await.set_permission_mode(wanted_mode);
            self.lock_slot().launch.permission_mode = wanted_mode;
        }
        Ok(())
    }
}

fn forget(shared: &ProcShared, id: &str) {
    if let Ok(mut w) = shared.responses.lock() {
        w.remove(id);
    }
}

/// `sentence`, and the useful end of what the program printed on standard error.
fn with_stderr(sentence: &str, stderr: &str) -> String {
    let tail: String = stderr
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if tail.is_empty() {
        return sentence.to_owned();
    }
    let chars: Vec<char> = tail.chars().collect();
    let start = chars.len().saturating_sub(500);
    let end: String = chars[start..].iter().collect();
    format!("{sentence} It said: {end}")
}

/// Read the program's output until it ends.
async fn read_lines(
    inner: Weak<Inner>,
    mut lines: JsonLines<ChildStdout>,
    shared: Arc<ProcShared>,
    writer: LineWriter<ChildStdin>,
    generation: u64,
) {
    loop {
        let v = match lines.next_value("claude").await {
            Ok(Some(v)) => v,
            Ok(None) | Err(_) => break,
        };
        if v.get("type").and_then(Value::as_str) == Some("control_response") {
            let id = v
                .pointer("/response/request_id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let waiter = shared.responses.lock().ok().and_then(|mut w| w.remove(&id));
            if let Some(tx) = waiter {
                let _ = tx.send(v);
            }
            continue;
        }
        if is_unknown_conversation(&v) {
            shared.unknown_conversation.store(true, Ordering::SeqCst);
            continue;
        }
        let Some(inner) = inner.upgrade() else {
            return;
        };
        inner.handle_line(v, &writer).await;
    }
    if shared.expected_exit.load(Ordering::SeqCst)
        || shared.unknown_conversation.load(Ordering::SeqCst)
    {
        return;
    }
    if let Some(inner) = inner.upgrade() {
        inner.process_died(generation).await;
    }
}

impl ClaudeSession {
    /// Answer a permission or plan request. `by_app`: the app says no, not the person.
    async fn decide(
        &self,
        request_id: &str,
        decision: ApprovalDecision,
        by_app: bool,
    ) -> Result<(), ProviderError> {
        let inner = &self.inner;
        let proc = inner.writer()?;
        let pending = {
            let mut tr = inner.tr.lock().await;
            match tr.pending(request_id) {
                None => {
                    return Err(ProviderError::Failed(
                        "Nothing is waiting for that approval any more.".into(),
                    ))
                }
                Some(Pending::Question { .. }) => {
                    return Err(ProviderError::Failed(
                        "That request is a question, not something to approve.".into(),
                    ))
                }
                Some(_) => {}
            }
            let pending = tr.take_pending(request_id);
            if let Some(t) = pending.as_ref().and_then(|p| p.tool_use_id()) {
                match &decision {
                    ApprovalDecision::Deny { .. } => tr.note_denied(t),
                    _ => tr.note_approved(t, inner.started.elapsed().as_millis() as u64),
                }
            }
            pending
        };
        let Some(pending) = pending else {
            return Ok(());
        };
        let reply = match &decision {
            ApprovalDecision::Deny { message: Some(why) } if by_app => refusal(request_id, why),
            _ => decision_reply(request_id, &pending, &decision),
        };
        proc.writer.send_json(&reply).await?;

        // Approving a plan makes Claude Code leave plan mode for `default`; put it where the
        // thread's access setting says.
        if matches!(pending, Pending::Plan { .. })
            && !matches!(decision, ApprovalDecision::Deny { .. })
        {
            let access = inner.lock_slot().access;
            let mode = settings::permission_mode(Mode::Build, access);
            if mode != "default" {
                match inner
                    .control(
                        &proc,
                        json!({"subtype": "set_permission_mode", "mode": mode}),
                        CONTROL_WAIT,
                    )
                    .await
                {
                    Ok(_) => {
                        inner.tr.lock().await.set_permission_mode(mode);
                        inner.lock_slot().launch.permission_mode = mode;
                    }
                    Err(e) => {
                        tracing::warn!(thread = %inner.thread_id, "claude: after the plan: {e}")
                    }
                }
            }
        }
        Ok(())
    }
}

#[async_trait::async_trait]
impl AgentSession for ClaudeSession {
    fn denial_note_needs_a_message(&self) -> bool {
        true
    }

    async fn start_turn(&self, input: TurnInput) -> Result<(), ProviderError> {
        let inner = &self.inner;
        inner.writer()?;
        // Claude Code may have gone to work by itself a moment ago: that is let end first,
        // so that its end is not taken for the end of the answer to this message.
        let began = tokio::time::Instant::now();
        while began.elapsed() < OWN_TURN_WAIT && inner.tr.lock().await.is_own_turn() {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        if inner.tr.lock().await.is_turn_active() {
            return Err(ProviderError::Failed(
                "Claude Code is still working on the previous message.".into(),
            ));
        }
        let line = crate::input::user_line(&input.parts).await?;
        inner.apply_settings(&input).await?;
        let proc = inner.writer()?;
        let mut tr = inner.tr.lock().await;
        for part in &input.parts {
            if let pp_protocol::timeline::InputPart::File { path, .. } = part {
                tr.note_attached(path);
            }
        }
        let begin = tr.begin_turn();
        match proc.writer.send_json(&line).await {
            Ok(()) => {
                inner.emit(begin);
                Ok(())
            }
            Err(e) => {
                let _ = tr.end_turn(TurnOutcome::Interrupted);
                Err(ProviderError::Failed(format!(
                    "The message could not be handed to Claude Code: {e}"
                )))
            }
        }
    }

    async fn interrupt(&self) -> Result<(), ProviderError> {
        let inner = &self.inner;
        let turn = {
            let mut tr = inner.tr.lock().await;
            if !tr.is_turn_active() {
                return Ok(());
            }
            tr.interrupt_requested();
            tr.turn_number()
        };
        if let Some(proc) = inner.current() {
            if let Err(e) = inner
                .control(&proc, json!({"subtype": "interrupt"}), CONTROL_WAIT)
                .await
            {
                tracing::warn!(thread = %inner.thread_id, "claude: interrupt: {e}");
            }
        }
        let weak = Arc::downgrade(inner);
        tokio::spawn(async move {
            tokio::time::sleep(INTERRUPT_GRACE).await;
            let Some(inner) = weak.upgrade() else {
                return;
            };
            let mut tr = inner.tr.lock().await;
            if tr.is_turn_active() && tr.turn_number() == turn {
                tracing::warn!(thread = %inner.thread_id, "claude: the interrupted turn did not end; ending it here");
                let events = tr.end_turn(TurnOutcome::Interrupted);
                inner.emit(events);
            }
        });
        Ok(())
    }

    async fn approve(
        &self,
        request_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), ProviderError> {
        self.decide(request_id, decision, false).await
    }

    async fn refuse(&self, request_id: &str, why: &str) -> Result<(), ProviderError> {
        let message = Some(why.to_owned());
        self.decide(request_id, ApprovalDecision::Deny { message }, true)
            .await
    }

    async fn answer(&self, request_id: &str, answers: Vec<Answer>) -> Result<(), ProviderError> {
        let inner = &self.inner;
        let proc = inner.writer()?;
        let pending = {
            let mut tr = inner.tr.lock().await;
            match tr.pending(request_id) {
                Some(Pending::Question { .. }) => tr.take_pending(request_id),
                Some(_) => {
                    return Err(ProviderError::Failed(
                        "That request is an approval, not a question.".into(),
                    ))
                }
                None => {
                    return Err(ProviderError::Failed(
                        "Nothing is waiting for that answer any more.".into(),
                    ))
                }
            }
        };
        let Some(pending) = pending else {
            return Ok(());
        };
        proc.writer
            .send_json(&answer_reply(request_id, &pending, &answers))
            .await?;
        Ok(())
    }

    async fn close(&self) {
        let inner = &self.inner;
        {
            let mut tr = inner.tr.lock().await;
            if !inner.closed.load(Ordering::SeqCst) {
                let mut events = tr.end_turn(TurnOutcome::Interrupted);
                events.push(AgentEvent::Closed { error: None });
                inner.emit(events);
                inner.closed.store(true, Ordering::SeqCst);
            }
        }
        inner.stop_current().await;
    }
}

impl Drop for ClaudeSession {
    fn drop(&mut self) {
        self.inner.closed.store(true, Ordering::SeqCst);
        let proc = self.inner.lock_slot().proc.take();
        if let Some(p) = proc {
            p.shared.expected_exit.store(true, Ordering::SeqCst);
            p.child.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stderr_is_folded_into_one_sentence() {
        assert_eq!(with_stderr("It broke.", ""), "It broke.");
        assert_eq!(
            with_stderr("It broke.", "line one\n\n  line two  \n"),
            "It broke. It said: line one line two"
        );
        let long = "x".repeat(2000);
        assert!(with_stderr("It broke.", &long).len() < 600);
    }
}
