//! One conversation: one `codex app-server` process, a task reading what it says, and the
//! [`AgentSession`] methods that talk to it. All translation is in [`crate::translate`];
//! this file only moves messages and keeps the process in hand.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard};
use std::time::Duration;

use pp_protocol::timeline::{Answer, ApprovalDecision};
use pp_provider::process::{Child, JsonLines, SpawnOptions};
use pp_provider::{AgentEvent, AgentSession, EventSink, ProviderError, SessionConfig, TurnInput};
use serde_json::{json, Value};
use tokio::process::{ChildStdin, ChildStdout};
use tokio::task::JoinHandle;

use crate::policy;
use crate::rpc::{classify, Incoming, RpcClient, RpcError};
use crate::translate::{thread_started, Out, Translator, RESUME_LOST_NOTICE};

/// How long `initialize` may take (the program loads its configuration first).
const INIT_WAIT: Duration = Duration::from_secs(20);
/// `account/read`.
const ACCOUNT_WAIT: Duration = Duration::from_secs(10);
/// `thread/start`.
const START_WAIT: Duration = Duration::from_secs(30);
/// `thread/resume` (it may load a long history).
const RESUME_WAIT: Duration = Duration::from_secs(60);
/// `turn/start`.
const TURN_WAIT: Duration = Duration::from_secs(30);
/// `turn/steer` and `turn/interrupt`.
const SHORT_WAIT: Duration = Duration::from_secs(10);
/// How long `interrupt` waits to learn the running turn's id.
const TURN_ID_WAIT: Duration = Duration::from_secs(5);
/// After its input is closed, how long the program gets to exit by itself.
const CLOSE_GRACE: Duration = Duration::from_secs(3);
/// How much of the end of standard error goes into a message about a crash.
const STDERR_IN_MESSAGE: usize = 600;

/// What to start: the program and anything added to its environment.
#[derive(Debug, Clone)]
pub(crate) struct Launch {
    pub program: PathBuf,
    pub env: Vec<(String, String)>,
}

/// Whether a `thread/resume` error says Codex no longer has the conversation (then a new
/// one is started, with a notice), as opposed to anything else (then starting fails with
/// Codex's own words). Codex's app-server answers an unknown thread with an invalid-request
/// error (-32600) whose message says no rollout (its stored transcript) was found; other
/// wordings of "not there" are accepted with that code too.
pub(crate) fn means_unknown_thread(e: &crate::rpc::RemoteError) -> bool {
    const INVALID_REQUEST: i64 = -32600;
    let m = e.message.to_ascii_lowercase();
    e.code == INVALID_REQUEST
        && (m.contains("no rollout")
            || m.contains("not found")
            || m.contains("unknown thread")
            || m.contains("does not exist")
            || m.contains("no such thread"))
}

/// Variables Codex sets for the commands it runs, which would tell a `codex` started by an
/// app that was itself started from inside Codex that it is in Codex's sandbox. They describe
/// the parent, not the person's setup, so they are not passed on. Everything else is
/// (`OPENAI_API_KEY` included: the person may rely on it, and `probe` reports
/// `auth.method = "api_key"` when Codex says that is how it is signed in).
pub(crate) const PARENT_SESSION_VARS: &[&str] =
    &["CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED"];

impl Launch {
    /// What to start for `args`.
    pub(crate) fn options(&self, args: &[&str], cwd: Option<&std::path::Path>) -> SpawnOptions {
        let mut opts = SpawnOptions::new(&self.program).args(args.iter().copied());
        if let Some(cwd) = cwd {
            opts = opts.cwd(cwd);
        }
        for name in PARENT_SESSION_VARS {
            opts = opts.env_remove(*name);
        }
        for (k, v) in &self.env {
            opts = opts.env(k, v);
        }
        opts
    }

    pub(crate) fn spawn(
        &self,
        args: &[&str],
        cwd: Option<&std::path::Path>,
    ) -> Result<Child, ProviderError> {
        Child::spawn(self.options(args, cwd)).map_err(|e| ProviderError::Failed(e.to_string()))
    }
}

#[cfg(test)]
mod launch_tests {
    use super::*;

    #[test]
    fn only_an_unknown_thread_starts_a_new_conversation() {
        let err = |code: i64, message: &str| crate::rpc::RemoteError {
            code,
            message: message.into(),
            data: None,
        };
        // The answer in synthetic-resume-unknown.jsonl.
        assert!(means_unknown_thread(&err(
            -32600,
            "no rollout found for thread id thr_gone"
        )));
        assert!(means_unknown_thread(&err(
            -32600,
            "Thread not found: thr_1"
        )));
        // Anything else is a failure to show, not a lost conversation.
        assert!(!means_unknown_thread(&err(-32603, "no rollout found")));
        assert!(!means_unknown_thread(&err(-32600, "invalid sandbox mode")));
        assert!(!means_unknown_thread(&err(-32000, "rate limited")));
    }

    #[test]
    fn the_parent_sandbox_is_not_passed_on_and_the_key_is() {
        let launch = Launch {
            program: PathBuf::from("codex"),
            env: vec![("CODEX_HOME".into(), "/somewhere".into())],
        };
        let opts = launch.options(&["app-server"], None);
        let gone: Vec<String> = opts
            .removed_from([
                "CODEX_SANDBOX",
                "CODEX_SANDBOX_NETWORK_DISABLED",
                "OPENAI_API_KEY",
                "CODEX_HOME",
                "PATH",
            ])
            .into_iter()
            .map(|k| k.to_string_lossy().into_owned())
            .collect();
        assert_eq!(gone, ["CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED"]);
        assert_eq!(opts.env.len(), 1);
    }
}

type Rpc = RpcClient<ChildStdin>;

struct State {
    thread_id: String,
    model: Option<String>,
    /// What the person said when declining a step, when it could not be sent at once.
    declined_note: Option<String>,
}

struct Shared {
    child: Child,
    rpc: Rpc,
    translator: StdMutex<Translator>,
    state: StdMutex<State>,
    events: EventSink,
    /// `Closed` has been sent: nothing more goes on the sink.
    closed: AtomicBool,
    /// `close` was called: the program's end is expected.
    closing: AtomicBool,
    /// The session has started (`SessionStarted` sent). Before that, the program's end is
    /// reported by `start_session`'s error, not on the sink.
    ready: AtomicBool,
    /// The program's output has ended.
    reader_done: AtomicBool,
    /// Its end has been reported on the sink.
    death_reported: AtomicBool,
}

fn lock<T>(m: &StdMutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Shared {
    fn emit(&self, events: Vec<AgentEvent>) {
        for e in events {
            if self.closed.load(Ordering::SeqCst) {
                return;
            }
            if matches!(e, AgentEvent::Closed { .. }) {
                self.closed.store(true, Ordering::SeqCst);
            }
            let _ = self.events.send(e);
        }
    }

    async fn carry_out(&self, outs: Vec<Out>) {
        for out in outs {
            match out {
                Out::Event(e) => self.emit(vec![e]),
                Out::Reply { id, result } => {
                    if let Err(e) = self.rpc.respond(&id, result).await {
                        tracing::warn!("codex: could not answer a request: {}", e.sentence());
                    }
                }
                Out::ReplyError { id, code, message } => {
                    if let Err(e) = self.rpc.respond_error(&id, code, &message).await {
                        tracing::warn!("codex: could not refuse a request: {}", e.sentence());
                    }
                }
            }
        }
    }

    /// The program ended without being asked to: fail the running turn, then `Closed`. Once.
    async fn report_death(&self) {
        if self.closing.load(Ordering::SeqCst) || self.death_reported.swap(true, Ordering::SeqCst) {
            return;
        }
        let message = self.death_message().await;
        if self.closing.load(Ordering::SeqCst) {
            return;
        }
        let events = lock(&self.translator).process_died(&message);
        self.emit(events);
    }

    /// Why the program ended, in a sentence, with the useful end of what it printed.
    async fn death_message(&self) -> String {
        self.child.settle_stderr(Duration::from_secs(2)).await;
        let status = tokio::time::timeout(Duration::from_secs(2), self.child.wait()).await;
        let how = match status {
            Ok(Ok(s)) => match s.code() {
                Some(c) => format!("Codex stopped unexpectedly (exit code {c})."),
                None => "Codex stopped unexpectedly.".into(),
            },
            _ => "Codex stopped unexpectedly.".into(),
        };
        match stderr_end(&self.child.stderr_tail()) {
            Some(tail) => format!("{how} It said: {tail}"),
            None => how,
        }
    }
}

/// The last lines of standard error, at most [`STDERR_IN_MESSAGE`] characters.
fn stderr_end(tail: &str) -> Option<String> {
    let trimmed = tail.trim();
    if trimmed.is_empty() {
        return None;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let start = chars.len().saturating_sub(STDERR_IN_MESSAGE);
    let mut text: String = chars[start..].iter().collect();
    if start > 0 {
        // Start at a line if one begins in what is kept.
        if let Some(nl) = text.find('\n') {
            text = text[nl + 1..].to_owned();
        }
        text = format!("...{text}");
    }
    Some(text.replace("\r\n", "\n"))
}

async fn read_loop(shared: Arc<Shared>, mut lines: JsonLines<ChildStdout>) {
    loop {
        let value = match lines.next_value("codex").await {
            Ok(Some(v)) => v,
            Ok(None) => break,
            Err(e) => {
                tracing::warn!("codex: reading its output failed: {e}");
                break;
            }
        };
        match classify(value) {
            Incoming::Response { id, result } => {
                if !shared.rpc.resolve(&id, result) {
                    tracing::debug!("codex: an answer nobody waits for (id {id})");
                }
            }
            Incoming::Request { id, method, params } => {
                let outs = lock(&shared.translator).on_request(id, &method, &params);
                shared.carry_out(outs).await;
            }
            Incoming::Notification { method, params } => {
                let outs = lock(&shared.translator).on_notification(&method, &params);
                shared.carry_out(outs).await;
            }
            Incoming::Invalid(why) => tracing::warn!("codex: skipped a message: {why}"),
        }
    }
    shared.rpc.close();
    shared.reader_done.store(true, Ordering::SeqCst);
    if shared.ready.load(Ordering::SeqCst) {
        shared.report_death().await;
    }
}

/// A running Codex conversation.
pub(crate) struct CodexSession {
    shared: Arc<Shared>,
    cwd: PathBuf,
    reader: StdMutex<Option<JoinHandle<()>>>,
    /// One `start_turn` at a time.
    starting: tokio::sync::Mutex<()>,
}

impl Drop for CodexSession {
    fn drop(&mut self) {
        // Nothing more is sent; the program is killed when the last handle to it goes.
        self.shared.closing.store(true, Ordering::SeqCst);
        self.shared.closed.store(true, Ordering::SeqCst);
        self.shared.child.kill();
        if let Some(h) = lock(&self.reader).take() {
            h.abort();
        }
    }
}

impl CodexSession {
    /// Start the program in `config.cwd`, say hello, and start or resume the thread.
    pub(crate) async fn start(
        launch: &Launch,
        config: SessionConfig,
        events: EventSink,
    ) -> Result<CodexSession, ProviderError> {
        let is_dir = tokio::fs::metadata(&config.cwd)
            .await
            .map(|m| m.is_dir())
            .unwrap_or(false);
        if !is_dir {
            return Err(ProviderError::Failed(format!(
                "The folder {} isn't there, so Codex has nowhere to work.",
                config.cwd.display()
            )));
        }
        let child = launch.spawn(&["app-server"], Some(&config.cwd))?;
        let lines = child
            .take_json_lines()
            .ok_or_else(|| ProviderError::Failed("Couldn't read what Codex says.".into()))?;
        let rpc = RpcClient::new(child.writer());
        let shared = Arc::new(Shared {
            child,
            rpc,
            translator: StdMutex::new(Translator::new(config.cwd.clone())),
            state: StdMutex::new(State {
                thread_id: String::new(),
                model: config.model.clone(),
                declined_note: None,
            }),
            events,
            closed: AtomicBool::new(false),
            closing: AtomicBool::new(false),
            ready: AtomicBool::new(false),
            reader_done: AtomicBool::new(false),
            death_reported: AtomicBool::new(false),
        });
        let reader = tokio::spawn(read_loop(shared.clone(), lines));
        let session = CodexSession {
            shared: shared.clone(),
            cwd: config.cwd.clone(),
            reader: StdMutex::new(Some(reader)),
            starting: tokio::sync::Mutex::new(()),
        };
        // From here a failure drops `session`, which kills the program.
        session.hello(&config).await?;
        Ok(session)
    }

    async fn hello(&self, config: &SessionConfig) -> Result<(), ProviderError> {
        let rpc = &self.shared.rpc;
        if let Err(e) = rpc
            .request("initialize", policy::initialize_params(), INIT_WAIT)
            .await
        {
            return Err(self.start_failure("Codex didn't start", &e).await);
        }
        rpc.notify("initialized", None)
            .await
            .map_err(|e| ProviderError::Failed(e.sentence()))?;

        if let Ok(account) = rpc
            .request(
                "account/read",
                json!({ "refreshToken": false }),
                ACCOUNT_WAIT,
            )
            .await
        {
            let signed_out = account.get("account").is_none_or(Value::is_null)
                && account.get("requiresOpenaiAuth").and_then(Value::as_bool) == Some(true);
            if signed_out {
                return Err(ProviderError::NotSignedIn(
                    "Codex isn't signed in. Run `codex login` in a terminal, then try again."
                        .into(),
                ));
            }
        }

        let mut started = None;
        if let Some(old) = config.resume.as_deref().filter(|r| !r.is_empty()) {
            match rpc
                .request(
                    "thread/resume",
                    policy::thread_resume_params(old, config),
                    RESUME_WAIT,
                )
                .await
            {
                Ok(result) => started = thread_started(&result),
                Err(RpcError::Remote(e)) if means_unknown_thread(&e) => {
                    tracing::info!("codex: could not resume {old}: {}", e.message);
                    let outs = lock(&self.shared.translator).queue_notice(RESUME_LOST_NOTICE);
                    self.shared.carry_out(outs).await;
                }
                Err(e) => {
                    return Err(self
                        .start_failure("Codex didn't reopen the conversation", &e)
                        .await)
                }
            }
        }
        let (thread_id, model) = match started {
            Some(s) => s,
            None => {
                let result = match rpc
                    .request(
                        "thread/start",
                        policy::thread_start_params(config),
                        START_WAIT,
                    )
                    .await
                {
                    Ok(r) => r,
                    Err(e) => {
                        return Err(self
                            .start_failure("Codex didn't start a conversation", &e)
                            .await)
                    }
                };
                thread_started(&result).ok_or_else(|| {
                    ProviderError::Failed(
                        "Codex started a conversation but did not say which one.".into(),
                    )
                })?
            }
        };
        lock(&self.shared.translator).set_thread(&thread_id);
        let model = model.or_else(|| config.model.clone());
        {
            let mut st = lock(&self.shared.state);
            st.thread_id = thread_id.clone();
            st.model = model.clone();
        }
        self.shared.emit(vec![AgentEvent::SessionStarted {
            resume: Some(thread_id),
            model,
        }]);
        self.shared.ready.store(true, Ordering::SeqCst);
        if self.shared.reader_done.load(Ordering::SeqCst) {
            // It ended between its answer and now, while the reader still held back.
            self.shared.report_death().await;
        }
        Ok(())
    }

    async fn start_failure(&self, what: &str, e: &RpcError) -> ProviderError {
        let mut message = format!("{what}: {}", e.sentence());
        if matches!(e, RpcError::Closed) {
            self.shared
                .child
                .settle_stderr(Duration::from_secs(2))
                .await;
            if let Some(tail) = stderr_end(&self.shared.child.stderr_tail()) {
                message = format!("{what}. It said: {tail}");
            }
        }
        ProviderError::Failed(message)
    }

    /// The program went away while `turn/start` was waiting. Its end, reported by the reader
    /// (or by `close`), completes the begun turn; if that has happened or is still to come,
    /// the turn counts as started, so exactly one `TurnCompleted` belongs to it.
    fn ended_or_will_end_the_turn(&self) -> bool {
        let open = lock(&self.shared.translator).turn_open();
        !open || !self.shared.closed.load(Ordering::SeqCst)
    }

    fn thread_id(&self) -> String {
        lock(&self.shared.state).thread_id.clone()
    }

    async fn steer_text(&self, input: Vec<Value>) -> bool {
        let turn_id = lock(&self.shared.translator)
            .codex_turn_id()
            .map(str::to_owned);
        let Some(turn_id) = turn_id else {
            return false;
        };
        let params = policy::turn_steer_params(&self.thread_id(), &turn_id, input);
        match self
            .shared
            .rpc
            .request("turn/steer", params, SHORT_WAIT)
            .await
        {
            Ok(_) => true,
            Err(e) => {
                tracing::info!("codex: steering was not taken: {}", e.sentence());
                false
            }
        }
    }
}

#[async_trait::async_trait]
impl AgentSession for CodexSession {
    async fn start_turn(&self, mut input: TurnInput) -> Result<(), ProviderError> {
        input.parts = pp_provider::attached::files_as_text(&input.parts).await;
        let _one = self.starting.lock().await;
        if self.shared.closed.load(Ordering::SeqCst) || self.shared.closing.load(Ordering::SeqCst) {
            return Err(ProviderError::Failed(
                "Codex has stopped, so it can't take another message.".into(),
            ));
        }
        if lock(&self.shared.translator).turn_open() {
            return Err(ProviderError::Failed(
                "Codex is still working on the last message.".into(),
            ));
        }
        let (thread_id, model, note) = {
            let mut st = lock(&self.shared.state);
            (
                st.thread_id.clone(),
                st.model.clone(),
                st.declined_note.take(),
            )
        };
        let params = policy::turn_start_params(
            &thread_id,
            &input,
            &self.cwd,
            model.as_deref(),
            note.as_deref(),
        );
        lock(&self.shared.translator).begin_turn();
        match self
            .shared
            .rpc
            .request("turn/start", params, TURN_WAIT)
            .await
        {
            Ok(result) => {
                let outs = lock(&self.shared.translator).turn_accepted(&result);
                self.shared.carry_out(outs).await;
                if let Some(m) = input.model.filter(|m| !m.is_empty()) {
                    lock(&self.shared.state).model = Some(m);
                }
                Ok(())
            }
            Err(RpcError::Closed) if self.ended_or_will_end_the_turn() => Ok(()),
            Err(e) => {
                lock(&self.shared.translator).abort_turn();
                if note.is_some() {
                    lock(&self.shared.state).declined_note = note;
                }
                Err(ProviderError::Failed(format!(
                    "Codex didn't take the message. {}",
                    e.sentence()
                )))
            }
        }
    }

    async fn steer(&self, input: TurnInput) -> Result<bool, ProviderError> {
        if self.shared.closed.load(Ordering::SeqCst) || !lock(&self.shared.translator).turn_open() {
            return Ok(false);
        }
        let parts = pp_provider::attached::files_as_text(&input.parts).await;
        Ok(self.steer_text(policy::user_inputs(&parts, None)).await)
    }

    async fn interrupt(&self) -> Result<(), ProviderError> {
        let deadline = tokio::time::Instant::now() + TURN_ID_WAIT;
        let turn_id = loop {
            let (open, id) = {
                let tr = lock(&self.shared.translator);
                (tr.turn_open(), tr.codex_turn_id().map(str::to_owned))
            };
            if !open {
                return Ok(());
            }
            if let Some(id) = id {
                break id;
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(ProviderError::Failed(
                    "Codex hasn't said which turn is running yet, so it couldn't be stopped. Try again in a moment."
                        .into(),
                ));
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        };
        let params = policy::turn_interrupt_params(&self.thread_id(), &turn_id);
        match self
            .shared
            .rpc
            .request("turn/interrupt", params, SHORT_WAIT)
            .await
        {
            Ok(_) => Ok(()),
            Err(_) if !lock(&self.shared.translator).turn_open() => Ok(()),
            Err(e) => Err(ProviderError::Failed(format!(
                "Codex didn't stop. {}",
                e.sentence()
            ))),
        }
    }

    async fn approve(
        &self,
        request_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), ProviderError> {
        let reply = lock(&self.shared.translator)
            .approval_reply(request_id, &decision)
            .map_err(ProviderError::Failed)?;
        self.shared
            .rpc
            .respond(&reply.rpc_id, reply.result)
            .await
            .map_err(|e| ProviderError::Failed(e.sentence()))?;
        if let Some(message) = reply.steer {
            let text = policy::declined_text(&message);
            let open = lock(&self.shared.translator).turn_open();
            let taken = open
                && self
                    .steer_text(vec![json!({ "type": "text", "text": text.clone() })])
                    .await;
            if !taken {
                lock(&self.shared.state).declined_note = Some(text);
            }
        }
        Ok(())
    }

    async fn answer(&self, request_id: &str, answers: Vec<Answer>) -> Result<(), ProviderError> {
        let (id, result) = lock(&self.shared.translator)
            .answer_reply(request_id, &answers)
            .map_err(ProviderError::Failed)?;
        self.shared
            .rpc
            .respond(&id, result)
            .await
            .map_err(|e| ProviderError::Failed(e.sentence()))
    }

    async fn close(&self) {
        if self.shared.closed.load(Ordering::SeqCst)
            || self.shared.closing.swap(true, Ordering::SeqCst)
        {
            return;
        }
        if let Err(e) = self.shared.child.shutdown(CLOSE_GRACE).await {
            tracing::warn!("codex: stopping it: {e}");
        }
        self.shared.rpc.close();
        let reader = lock(&self.reader).take();
        if let Some(mut h) = reader {
            if tokio::time::timeout(Duration::from_secs(2), &mut h)
                .await
                .is_err()
            {
                h.abort();
            }
        }
        let events = lock(&self.shared.translator).close_events();
        self.shared.emit(events);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_end_of_stderr_is_kept_from_a_line_start() {
        assert_eq!(stderr_end("  \n "), None);
        assert_eq!(stderr_end("boom\r\n").as_deref(), Some("boom"));
        let long = format!("{}\nlast line: auth failed", "x".repeat(2000));
        let end = stderr_end(&long).unwrap();
        assert_eq!(end, "...last line: auth failed");
    }
}
