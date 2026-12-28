//! One conversation with an ACP agent: the program, the connection, the reader that feeds
//! the translator in order, and the turns.
//!
//! Events are sent to the engine while the translator is locked, so their order is the
//! order the translator produced them in whichever task produced them. Answers to the
//! agent are sent after the lock is released.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use pp_protocol::timeline::{Answer, ApprovalDecision, InputPart};
use pp_provider::process::Child;
use pp_provider::{AgentSession, EventSink, ProviderError, SessionConfig, TurnInput};
use serde_json::{json, Value};
use tokio::process::ChildStdin;
use tokio::sync::{mpsc, Notify};
use tokio::task::JoinHandle;

use crate::agents::AcpAgent;
use crate::conn::{connect, death_message, initialize};
use crate::jsonrpc::{CallError, Incoming, Rpc};
use crate::settings::{choose_mode, effort_change, mode_change, model_change, Change, Missing};
use crate::translate::{setup_error, Action, Config, PromptEnd, Translator};
use crate::wire::{
    codes, InitializeResponse, LoadSessionRequest, NewSessionRequest, PromptCapabilities,
    PromptResponse, SessionSetup,
};
use crate::AgentCache;

/// Time limits for the requests of a session (the prompt itself has none).
const INITIALIZE_LIMIT: Duration = Duration::from_secs(20);
const NEW_SESSION_LIMIT: Duration = Duration::from_secs(60);
const LOAD_SESSION_LIMIT: Duration = Duration::from_secs(120);
const SETTING_LIMIT: Duration = Duration::from_secs(10);
const CLOSE_REQUEST_LIMIT: Duration = Duration::from_secs(2);
/// After `session/cancel`, how long the agent gets to answer the prompt with `cancelled`
/// before the turn is ended here as interrupted.
const CANCEL_GRACE: Duration = Duration::from_secs(10);
/// How long `close` waits for an interrupted turn to end.
const CLOSE_TURN_WAIT: Duration = Duration::from_secs(3);
/// After closing its input, how long the program gets to end on its own.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);
/// The largest picture sent to an agent.
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

pub(crate) struct Shared {
    agent: AcpAgent,
    rpc: Arc<Rpc<ChildStdin>>,
    tr: Mutex<Translator>,
    events: EventSink,
    cwd: PathBuf,
    prompt_caps: Mutex<PromptCapabilities>,
    can_close: std::sync::atomic::AtomicBool,
    cache: Arc<Mutex<AgentCache>>,
    said_missing: Mutex<HashSet<Missing>>,
    closing: std::sync::atomic::AtomicBool,
    turn_done: Notify,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Shared {
    /// Run `f` on the translator, send its events at once (in order, under the lock), then
    /// send its answers to the agent.
    async fn run<F>(&self, f: F)
    where
        F: FnOnce(&mut Translator) -> Vec<Action>,
    {
        let rest = {
            let mut tr = lock(&self.tr);
            let actions = f(&mut tr);
            let mut rest = Vec::new();
            for a in actions {
                match a {
                    Action::Emit(e) => {
                        let _ = self.events.send(e);
                    }
                    other => rest.push(other),
                }
            }
            rest
        };
        for a in rest {
            match a {
                Action::Respond { id, result } => {
                    if let Err(e) = self.rpc.respond(id, result).await {
                        tracing::warn!("{}: couldn't answer a request: {e:?}", self.agent.id);
                    }
                }
                Action::ServeFs { id, method, params } => {
                    let result = crate::fsproxy::serve(&method, &params, &self.cwd).await;
                    if let Err(e) = self.rpc.respond(id, result).await {
                        tracing::warn!("{}: couldn't answer a file request: {e:?}", self.agent.id);
                    }
                }
                Action::Emit(_) => {}
            }
        }
    }

    fn session_id(&self) -> String {
        lock(&self.tr).session_id().unwrap_or_default().to_owned()
    }

    fn is_closing(&self) -> bool {
        self.closing.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Remember what this session reported, for `probe`.
    fn update_cache(&self) {
        let (models, commands, plan) = {
            let tr = lock(&self.tr);
            let opts = tr.options();
            let ids = opts.mode_ids();
            let plan = (!ids.is_empty()).then(|| {
                ids.iter().any(|i| {
                    self.agent
                        .modes
                        .plan
                        .iter()
                        .any(|p| p.eq_ignore_ascii_case(i))
                })
            });
            (
                opts.models(lock(&self.prompt_caps).image),
                tr.commands().to_vec(),
                plan,
            )
        };
        let mut c = lock(&self.cache);
        let before = (c.models.clone(), c.commands.len(), c.plan_mode);
        if !models.is_empty() {
            c.models = models;
        }
        if !commands.is_empty() {
            c.commands = commands;
        }
        if plan.is_some() {
            c.plan_mode = plan;
        }
        // Kept for the next run of the app, so its lists are there before a conversation.
        if before != (c.models.clone(), c.commands.len(), c.plan_mode) {
            c.save(self.agent.id);
        }
    }

    /// Ask the agent for one change, and take its answer into the translator.
    async fn change(&self, change: Change) {
        let sid = self.session_id();
        let (method, params) = change.request(&sid);
        if let Change::SetMode { mode_id } | Change::ConfigOption { value: mode_id, .. } = &change {
            if lock(&self.tr).options().mode_ids().contains(mode_id) {
                lock(&self.tr).expect_mode(mode_id);
            }
        }
        match self.rpc.call(method, params, Some(SETTING_LIMIT)).await {
            Ok(v) => {
                let change = change.clone();
                self.run(move |t| match change {
                    Change::ConfigOption { .. } => {
                        let config = v
                            .get("configOptions")
                            .map(|c| {
                                crate::wire::parse_or_default::<crate::wire::ConfigOptionUpdate>(
                                    &json!({ "configOptions": c }),
                                )
                                .config_options
                            })
                            .unwrap_or_default();
                        if config.is_empty() {
                            Vec::new()
                        } else {
                            t.replace_config(config)
                        }
                    }
                    Change::SetMode { mode_id } => {
                        t.mode_set(&mode_id);
                        Vec::new()
                    }
                    Change::SetModel { model_id } => t.legacy_model_set(&model_id),
                })
                .await;
            }
            Err(e) => tracing::warn!(
                "{}: {method} was not taken: {}",
                self.agent.id,
                e.sentence(self.agent.name)
            ),
        }
    }

    /// Bring the session's mode, model and effort to this turn's settings, where the agent
    /// offers them. A setting with no matching mode gets one notice per session.
    async fn apply_settings(&self, input: &TurnInput) {
        let opts = lock(&self.tr).options().clone();
        let choice = choose_mode(&self.agent.modes, &opts, input.mode, input.access);
        for m in choice.missing {
            if lock(&self.said_missing).insert(m) {
                let text = m.sentence(self.agent.name);
                self.run(|t| t.notice(&text)).await;
            }
        }
        if let Some(target) = choice.target {
            if let Some(change) = mode_change(&opts, &target) {
                self.change(change).await;
            }
        }
        if let Some(model) = &input.model {
            let opts = lock(&self.tr).options().clone();
            if let Some(change) = model_change(&opts, model) {
                self.change(change).await;
            }
        }
        if let Some(effort) = input.effort {
            let opts = lock(&self.tr).options().clone();
            if let Some(change) = effort_change(&opts, effort) {
                self.change(change).await;
            }
        }
    }

    /// The person's message as ACP content blocks, the agent's limits respected.
    async fn prompt_blocks(&self, input: &TurnInput, prefix: Option<String>) -> Vec<Value> {
        let mut blocks = Vec::new();
        if let Some(p) = prefix {
            blocks.push(json!({ "type": "text", "text": p }));
        }
        for part in &input.parts {
            match part {
                InputPart::Text { text } => blocks.push(json!({ "type": "text", "text": text })),
                InputPart::Mention { path } => {
                    let abs = self.cwd.join(path);
                    blocks.push(json!({
                        "type": "resource_link",
                        "uri": file_uri(&abs),
                        "name": path,
                    }));
                }
                InputPart::Image { path, mime } => {
                    blocks.push(self.image_block(Path::new(path), mime).await);
                }
                InputPart::File { path, name } => blocks.push(json!({
                    "type": "text",
                    "text": pp_provider::attached::file_as_text(path, name).await,
                })),
            }
        }
        if blocks.is_empty() {
            blocks.push(json!({ "type": "text", "text": "" }));
        }
        blocks
    }

    async fn image_block(&self, path: &Path, mime: &str) -> Value {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "picture".into());
        let note = |why: &str| json!({ "type": "text", "text": format!("[A picture was attached ({name}), but {why}.]") });
        let images = lock(&self.prompt_caps).image;
        if !images {
            return note(&format!("{} can't take pictures", self.agent.name));
        }
        match tokio::fs::metadata(path).await {
            Ok(m) if m.len() > MAX_IMAGE_BYTES => return note("it is too large to send"),
            Ok(_) => {}
            Err(_) => return note("the file could not be found"),
        }
        match tokio::fs::read(path).await {
            Ok(bytes) => json!({ "type": "image", "mimeType": mime, "data": base64(&bytes) }),
            Err(_) => note("the file could not be read"),
        }
    }
}

/// One turn: settings, the prompt, and the end of the turn when the agent answers.
async fn run_turn(shared: Arc<Shared>, generation: u64, input: TurnInput) {
    shared.apply_settings(&input).await;
    if lock(&shared.tr).current_generation() != Some(generation) {
        return;
    }
    if lock(&shared.tr).cancel_requested() {
        shared
            .run(|t| {
                t.end_turn(
                    generation,
                    PromptEnd::Stopped(crate::wire::StopReason::Cancelled),
                )
            })
            .await;
        shared.turn_done.notify_waiters();
        return;
    }
    let prefix = lock(&shared.tr).take_deny_notes();
    let prompt = shared.prompt_blocks(&input, prefix).await;
    let sid = shared.session_id();
    let started = shared
        .rpc
        .start_call(
            "session/prompt",
            json!({ "sessionId": sid, "prompt": prompt }),
        )
        .await;
    let end = match started {
        Err(CallError::Closed) => return,
        Err(e) => PromptEnd::Error(e),
        Ok((_, rx)) => {
            // An interrupt that came while the prompt was being sent: say it again now that
            // the agent has a prompt to cancel.
            if lock(&shared.tr).cancel_requested() {
                let _ = shared
                    .rpc
                    .notify("session/cancel", json!({ "sessionId": sid }))
                    .await;
            }
            match rx.await {
                Ok(Ok(v)) => {
                    let r: PromptResponse = serde_json::from_value(v).unwrap_or_default();
                    PromptEnd::Stopped(r.stop_reason)
                }
                Ok(Err(e)) => PromptEnd::Error(CallError::Rpc(e)),
                // The connection is gone: the reader ends the turn with the reason.
                Err(_) => return,
            }
        }
    };
    shared.run(|t| t.end_turn(generation, end)).await;
    shared.update_cache();
    shared.turn_done.notify_waiters();
}

/// Read everything the agent sends, in order, until it stops.
async fn reader(shared: Weak<Shared>, child: Weak<Child>, mut rx: mpsc::Receiver<Incoming>) {
    while let Some(msg) = rx.recv().await {
        let Some(s) = shared.upgrade() else { return };
        match msg {
            Incoming::Response { id, result } => {
                if !s.rpc.resolve(&id, result) {
                    tracing::debug!(
                        "{}: an answer to a request no longer waited for",
                        s.agent.id
                    );
                }
            }
            Incoming::Notification { method, params } => {
                s.run(|t| t.handle_notification(&method, &params)).await;
            }
            Incoming::Request { id, method, params } => {
                s.run(|t| t.handle_request(id, &method, &params)).await;
            }
        }
    }
    let Some(s) = shared.upgrade() else { return };
    s.rpc.close();
    if s.is_closing() {
        return;
    }
    let message = match child.upgrade() {
        Some(c) => death_message(&c, s.agent.name).await,
        None => format!("{} stopped.", s.agent.name),
    };
    s.run(|t| t.closed(Some(message))).await;
    s.turn_done.notify_waiters();
}

/// A running ACP session.
pub(crate) struct AcpSession {
    shared: Arc<Shared>,
    child: Arc<Child>,
    tasks: Mutex<Vec<JoinHandle<()>>>,
}

impl Drop for AcpSession {
    fn drop(&mut self) {
        // The program dies with `child`; nothing of ours may outlive the session either.
        for t in lock(&self.tasks).drain(..) {
            t.abort();
        }
        self.child.kill();
    }
}

impl AcpSession {
    /// Start the program, say hello, and open (or pick up) the conversation.
    pub(crate) async fn start(
        agent: AcpAgent,
        program: PathBuf,
        config: SessionConfig,
        events: EventSink,
        cache: Arc<Mutex<AgentCache>>,
    ) -> Result<AcpSession, ProviderError> {
        let is_dir = tokio::fs::metadata(&config.cwd)
            .await
            .map(|m| m.is_dir())
            .unwrap_or(false);
        if !is_dir || !config.cwd.is_absolute() {
            return Err(ProviderError::Failed(format!(
                "The folder {} isn't there, so {} has nowhere to work.",
                config.cwd.display(),
                agent.name
            )));
        }
        let conn = connect(&agent, &program, &config.cwd)?;
        let child = conn.child;
        let rpc = conn.rpc;

        let tr = Translator::new(Config {
            agent_name: agent.name.to_owned(),
            cwd: config.cwd.clone(),
            client_fs: agent.client_fs,
            not_signed_in: agent.not_signed_in_message(None),
        });
        let shared = Arc::new(Shared {
            agent: agent.clone(),
            rpc: rpc.clone(),
            tr: Mutex::new(tr),
            events: events.clone(),
            cwd: config.cwd.clone(),
            prompt_caps: Mutex::new(PromptCapabilities::default()),
            can_close: std::sync::atomic::AtomicBool::new(false),
            cache,
            said_missing: Mutex::new(HashSet::new()),
            closing: std::sync::atomic::AtomicBool::new(false),
            turn_done: Notify::new(),
        });
        // The one reader of everything the agent sends, from the first line on.
        let reader_task = tokio::spawn(reader(
            Arc::downgrade(&shared),
            Arc::downgrade(&child),
            conn.incoming,
        ));
        let not_signed_in = || ProviderError::NotSignedIn(agent.not_signed_in_message(None));
        let init: InitializeResponse = match initialize(&rpc, &agent, INITIALIZE_LIMIT).await {
            Ok(r) => r,
            Err(e) => {
                return Err(give_up(
                    &shared,
                    &child,
                    &reader_task,
                    ProviderError::Failed(e),
                ));
            }
        };
        *lock(&shared.prompt_caps) = init.agent_capabilities.prompt_capabilities;
        shared.can_close.store(
            init.agent_capabilities.session_capabilities.close.is_some(),
            std::sync::atomic::Ordering::SeqCst,
        );

        let cwd = config.cwd.to_string_lossy().into_owned();
        let caps = &init.agent_capabilities;
        let app_tools = app_tool_servers(config.mcp_config.as_deref());
        let mut setup: Option<(String, SessionSetup)> = None;
        if let Some(old) = &config.resume {
            let req = LoadSessionRequest {
                session_id: old.clone(),
                cwd: cwd.clone(),
                mcp_servers: app_tools.clone(),
            };
            let params = serde_json::to_value(&req).unwrap_or(Value::Null);
            // `session/resume` picks up without replaying; `session/load` replays the whole
            // history, which is swallowed (the engine has it already).
            let attempt = if caps.session_capabilities.resume.is_some() {
                Some(
                    rpc.call("session/resume", params, Some(LOAD_SESSION_LIMIT))
                        .await,
                )
            } else if caps.load_session {
                lock(&shared.tr).begin_replay();
                let r = rpc
                    .call("session/load", params, Some(LOAD_SESSION_LIMIT))
                    .await;
                lock(&shared.tr).end_replay();
                Some(r)
            } else {
                None
            };
            let lost = match attempt {
                Some(Ok(v)) => {
                    let s: SessionSetup = serde_json::from_value(v).unwrap_or_default();
                    setup = Some((old.clone(), s));
                    None
                }
                Some(Err(e)) if e.code() == Some(codes::AUTH_REQUIRED) => {
                    return Err(give_up(&shared, &child, &reader_task, not_signed_in()));
                }
                Some(Err(e)) => {
                    tracing::warn!("{}: picking up the conversation failed: {e:?}", agent.id);
                    Some(format!(
                        "{} couldn't pick up the earlier conversation, so this is a new one.",
                        agent.name
                    ))
                }
                None => Some(format!(
                    "{} can't pick up an earlier conversation, so this is a new one.",
                    agent.name
                )),
            };
            if let Some(text) = lost {
                // No turn runs yet: the notice is kept for the first one.
                shared.run(|t| t.notice(&text)).await;
            }
        }
        let (session_id, setup) = match setup {
            Some(s) => s,
            None => {
                let req = NewSessionRequest {
                    cwd,
                    mcp_servers: app_tools.clone(),
                };
                let params = serde_json::to_value(&req).unwrap_or(Value::Null);
                match rpc
                    .call("session/new", params, Some(NEW_SESSION_LIMIT))
                    .await
                {
                    Ok(v) => {
                        let s: SessionSetup = serde_json::from_value(v).unwrap_or_default();
                        match s.session_id.clone().filter(|i| !i.is_empty()) {
                            Some(id) => (id, s),
                            None => {
                                let e = ProviderError::Failed(format!(
                                    "{} started a conversation without an id.",
                                    agent.name
                                ));
                                return Err(give_up(&shared, &child, &reader_task, e));
                            }
                        }
                    }
                    Err(e) => {
                        let e = setup_error(agent.name, &agent.not_signed_in_message(None), &e);
                        return Err(give_up(&shared, &child, &reader_task, e));
                    }
                }
            }
        };
        shared.run(|t| t.session_ready(&session_id, &setup)).await;
        shared.update_cache();
        Ok(AcpSession {
            shared,
            child,
            tasks: Mutex::new(vec![reader_task]),
        })
    }

    fn spawn(&self, task: JoinHandle<()>) {
        let mut tasks = lock(&self.tasks);
        tasks.retain(|t| !t.is_finished());
        tasks.push(task);
    }
}

/// Give up starting a session: nothing more is sent on the sink, the program is stopped.
fn give_up(
    shared: &Shared,
    child: &Child,
    reader: &JoinHandle<()>,
    error: ProviderError,
) -> ProviderError {
    shared
        .closing
        .store(true, std::sync::atomic::Ordering::SeqCst);
    reader.abort();
    child.kill();
    error
}

#[async_trait::async_trait]
impl AgentSession for AcpSession {
    async fn start_turn(&self, input: TurnInput) -> Result<(), ProviderError> {
        let s = &self.shared;
        let generation = {
            let mut tr = lock(&s.tr);
            if s.is_closing() || tr.is_closed() {
                return Err(ProviderError::Failed(format!(
                    "{} has stopped, so it can't take another message.",
                    s.agent.name
                )));
            }
            if tr.turn_running() {
                return Err(ProviderError::Failed(format!(
                    "{} is still working on the last message.",
                    s.agent.name
                )));
            }
            let (generation, actions) = tr.begin_turn();
            for a in actions {
                if let Action::Emit(e) = a {
                    let _ = s.events.send(e);
                }
            }
            generation
        };
        let task = tokio::spawn(run_turn(s.clone(), generation, input));
        self.spawn(task);
        Ok(())
    }

    async fn interrupt(&self) -> Result<(), ProviderError> {
        let s = &self.shared;
        let Some(generation) = lock(&s.tr).current_generation() else {
            return Ok(());
        };
        s.run(|t| t.interrupt()).await;
        let sid = s.session_id();
        if let Err(e) = s
            .rpc
            .notify("session/cancel", json!({ "sessionId": sid }))
            .await
        {
            tracing::warn!("{}: couldn't send session/cancel: {e:?}", s.agent.id);
        }
        let weak = Arc::downgrade(s);
        self.spawn(tokio::spawn(async move {
            tokio::time::sleep(CANCEL_GRACE).await;
            let Some(s) = weak.upgrade() else { return };
            if lock(&s.tr).current_generation() == Some(generation) {
                tracing::warn!(
                    "{}: the agent did not confirm the stop; the turn is ended here",
                    s.agent.id
                );
                s.run(|t| {
                    t.end_turn(
                        generation,
                        PromptEnd::Stopped(crate::wire::StopReason::Cancelled),
                    )
                })
                .await;
                s.turn_done.notify_waiters();
            }
        }));
        Ok(())
    }

    async fn approve(
        &self,
        request_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), ProviderError> {
        let result = {
            let mut tr = lock(&self.shared.tr);
            tr.approve(request_id, &decision)
        };
        match result {
            Ok(actions) => {
                self.shared.run(move |_| actions).await;
                Ok(())
            }
            Err(m) => Err(ProviderError::Failed(m)),
        }
    }

    async fn answer(&self, _request_id: &str, _answers: Vec<Answer>) -> Result<(), ProviderError> {
        Err(ProviderError::Failed(format!(
            "{} doesn't ask questions this way, so there is nothing to answer.",
            self.shared.agent.name
        )))
    }

    async fn close(&self) {
        let s = &self.shared;
        if s.closing.swap(true, std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let running = lock(&s.tr).current_generation();
        if let Some(generation) = running {
            let _ = self.interrupt().await;
            let deadline = tokio::time::Instant::now() + CLOSE_TURN_WAIT;
            loop {
                let notified = s.turn_done.notified();
                tokio::pin!(notified);
                notified.as_mut().enable();
                if lock(&s.tr).current_generation() != Some(generation) {
                    break;
                }
                if tokio::time::timeout_at(deadline, notified).await.is_err() {
                    break;
                }
            }
            s.run(|t| {
                t.end_turn(
                    generation,
                    PromptEnd::Stopped(crate::wire::StopReason::Cancelled),
                )
            })
            .await;
        }
        if s.can_close.load(std::sync::atomic::Ordering::SeqCst) {
            let sid = s.session_id();
            let _ = s
                .rpc
                .call(
                    "session/close",
                    json!({ "sessionId": sid }),
                    Some(CLOSE_REQUEST_LIMIT),
                )
                .await;
        }
        s.update_cache();
        let _ = self.child.shutdown(SHUTDOWN_GRACE).await;
        s.rpc.close();
        s.run(|t| t.closed(None)).await;
        for t in lock(&self.tasks).drain(..) {
            t.abort();
        }
    }
}

/// A `file://` URI for an absolute path, with forward slashes and anything but plain
/// characters percent-encoded.
pub(crate) fn file_uri(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    let mut out = String::from("file://");
    if !s.starts_with('/') {
        out.push('/');
    }
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' | b':' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Standard base64 with padding.
pub(crate) fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            T[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            T[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn file_uris_are_encoded() {
        if cfg!(windows) {
            assert_eq!(
                file_uri(Path::new(r"C:\My Projects\a#b.rs")),
                "file:///C:/My%20Projects/a%23b.rs"
            );
        } else {
            assert_eq!(
                file_uri(Path::new("/home/me/My Projects/a#b.rs")),
                "file:///home/me/My%20Projects/a%23b.rs"
            );
        }
    }
}

/// The app's own tool servers for this thread, as servers the agent starts itself: every ACP
/// agent takes MCP servers that are programs talking over standard input and output, so each
/// one is this very program started as a go-between (`mcp-bridge`) to the app's server.
/// Empty when the engine gave none, or the file cannot be read.
fn app_tool_servers(file: Option<&std::path::Path>) -> Vec<Value> {
    let Some(file) = file else {
        return Vec::new();
    };
    let Ok(program) = std::env::current_exe() else {
        return Vec::new();
    };
    let Some(config) = std::fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
    else {
        return Vec::new();
    };
    let Some(servers) = config.get("mcpServers").and_then(Value::as_object) else {
        return Vec::new();
    };
    servers
        .iter()
        .filter_map(|(name, server)| {
            // The person's own connector: a program, started as it is. What it needs from
            // the environment is named in the file; the values are read here, from the
            // environment this app runs in, and go to the agent in memory only.
            if let Some(command) = server.get("command").and_then(Value::as_str) {
                let env: Vec<Value> = server
                    .get("env")
                    .and_then(Value::as_object)
                    .map(|vars| {
                        vars.keys()
                            .filter_map(|n| {
                                let value = std::env::var(n).ok()?;
                                Some(serde_json::json!({"name": n, "value": value}))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                return Some(serde_json::json!({
                    "name": name,
                    "command": command,
                    "args": server.get("args").cloned().unwrap_or_else(|| serde_json::json!([])),
                    "env": env,
                }));
            }
            let url = server.get("url")?.as_str()?;
            let auth = server.get("headers")?.get("Authorization")?.as_str()?;
            let mut env = vec![
                serde_json::json!({"name": "PP_MCP_URL", "value": url}),
                serde_json::json!({"name": "PP_MCP_AUTH", "value": auth}),
            ];
            // A plugin's tools go by the plugin's name, not as the app's own.
            if url.contains("/agent/plugin/") {
                env.push(
                    serde_json::json!({"name": "PP_MCP_PREFIX", "value": format!("{name}__")}),
                );
            }
            Some(serde_json::json!({
                "name": name,
                "command": program.to_string_lossy(),
                "args": ["mcp-bridge"],
                "env": env,
            }))
        })
        .collect()
}
