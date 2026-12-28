//! The engine's shared state: what every handler and every thread's actor reaches through.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pp_checkpoints::Checkpoints;
use pp_protocol::api::projects::{Project, ProjectsChanged, ProjectsListResult};
use pp_protocol::api::providers::SlashCommand;
use pp_protocol::api::threads::{
    QueuedMessage, Thread, ThreadQueued, ThreadQueuedEvent, ThreadUpdated,
};
use pp_protocol::ApiError;
use pp_providers::Registry;
use pp_rpc::Events;
use pp_store::{QueuedTurn, Store};
use tokio::sync::{mpsc, oneshot};

use crate::actor::{self, Cmd};
use crate::sessions::LiveSessions;
use crate::util::now_ms;

/// The engine's time limits and bounds. The defaults are what the app runs with; tests make
/// them shorter.
#[derive(Debug, Clone)]
pub struct Tuning {
    /// How long a provider has to end a turn after it was asked to stop, before the engine
    /// closes the session and ends the turn itself.
    pub interrupt_grace: Duration,
    /// A session with no turn for this long is closed.
    pub idle_session: Duration,
    /// At most this many sessions are open; the one idle longest is closed first.
    pub max_live_sessions: usize,
    /// Streaming text is written to the database at most this often per item.
    pub delta_flush: Duration,
    /// How long a provider has to start a session.
    pub session_start: Duration,
    /// How long a provider has to take a message, an approval, an answer.
    pub provider_call: Duration,
    /// A running turn that sends nothing at all for this long, while nothing waits on the
    /// person, is ended as failed and its session closed.
    pub silent_turn: Duration,
    /// How long a project's setup command may run in a new worktree.
    pub setup_limit: Duration,
    /// How long one call of the team's tools waits for a helper before it answers "still
    /// working" (see `team::CALL_WAIT`).
    pub helper_call_wait: Duration,
    /// The person's home folder, where their own skills are looked for. `None`: nowhere
    /// (tests, so that what is on the computer they run on does not show up in them).
    pub home: Option<std::path::PathBuf>,
}

impl Default for Tuning {
    fn default() -> Self {
        Self {
            interrupt_grace: Duration::from_secs(10),
            idle_session: Duration::from_secs(30 * 60),
            max_live_sessions: 8,
            delta_flush: Duration::from_secs(2),
            session_start: Duration::from_secs(60),
            provider_call: Duration::from_secs(30),
            silent_turn: Duration::from_secs(15 * 60),
            setup_limit: Duration::from_secs(15 * 60),
            helper_call_wait: crate::team::CALL_WAIT,
            home: pp_provider::home_dir(),
        }
    }
}

/// How long a handler waits for a thread's actor to answer.
pub const ACTOR_ANSWER: Duration = Duration::from_secs(120);
/// Beyond the provider's grace, how long a stopping actor has to close its session (at most
/// 5 s) and take the saved point after the turn.
const ACTOR_WIND_DOWN: Duration = Duration::from_secs(10);

pub struct Engine {
    pub store: Store,
    pub events: Events,
    pub providers: Registry,
    pub checkpoints: Checkpoints,
    pub data_dir: PathBuf,
    pub tuning: Tuning,
    pub sessions: LiveSessions,
    /// Which folders have a turn running, and the gate a restore holds.
    pub busy: crate::busy::Busy,
    /// Held while the settings are read, changed and written back.
    pub settings_lock: tokio::sync::Mutex<()>,
    actors: Mutex<HashMap<String, actor::Handle>>,
    /// Held while a set of versions on a timeline is changed.
    pub variants_lock: tokio::sync::Mutex<()>,
    /// One for each thread with helpers: held while a run of its is started or its copies are
    /// taken away. Gone when nobody holds it.
    team_locks: Mutex<HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>>,
    /// The threads for which a helper's work is being checked and merged.
    pub merging: Mutex<std::collections::HashSet<String>>,
    /// The commit of each helper's run that last passed the project's check, and that check:
    /// the same work is not checked twice (before its review and again before its merge).
    pub checked: Mutex<HashMap<String, (String, String)>>,
    /// Held while the app checks finished work by itself: one project's tests at a time.
    pub checking: tokio::sync::Mutex<()>,
    /// Held while a plan is weighed against the person's limit.
    pub plan_lock: tokio::sync::Mutex<()>,
    /// Held while a project's Main thread is looked for and made.
    pub main_lock: tokio::sync::Mutex<()>,
    /// What is remembered of each project's reported faults between looks.
    pub issues: crate::issues::Issues,
    /// The jobs that are being done by themselves now.
    pub jobs: crate::jobs::Jobs,
    /// The icon found in each project's files.
    pub icons: crate::icons::Icons,
    /// The map of each project's code.
    pub map: crate::map::ProjectMap,
    /// What each agent last said of the person's limits, and when. Kept in a file too, so
    /// that work is held back after a restart before any agent has spoken again.
    pub limits: Mutex<crate::limits::Limits>,
    /// Held while that file is written.
    pub limits_file: tokio::sync::Mutex<()>,
    /// When each agent was last asked how much is used.
    pub limits_asked: Mutex<HashMap<String, std::time::Instant>>,
    /// What each agent said can be typed after `/` in each folder, and when it said so.
    pub commands: Mutex<HashMap<(String, String), (std::time::Instant, Vec<SlashCommand>)>>,
    /// The doors onto dev servers that the Preview panel frames.
    pub previews: crate::preview::Previews,
    /// The tools agents are given for the preview.
    pub agent_preview: crate::agent_preview::AgentPreview,
    /// The threads that have tabs in the browser side.
    pub placed: crate::web_chat::Placed,
    /// The connectors every agent gets.
    pub plugins: crate::plugins::Plugins,
    /// The app being built, where an agent asked for it to be started.
    pub runs: crate::runs::Runs,
    /// Held while a question of an agent's to the person is ended (see `asks`).
    pub asks_lock: tokio::sync::Mutex<()>,
    /// The port the engine listens on, once it does.
    port: std::sync::atomic::AtomicU16,
    stopping: AtomicBool,
    saved_point_warned: AtomicBool,
}

impl Engine {
    pub fn new(
        store: Store,
        events: Events,
        providers: Registry,
        data_dir: PathBuf,
        tuning: Tuning,
    ) -> Arc<Self> {
        let limits = Mutex::new(crate::limits::kept(&data_dir));
        let plugins = crate::plugins::Plugins::new(&data_dir);
        Arc::new(Self {
            checkpoints: Checkpoints::open(&data_dir),
            sessions: LiveSessions::new(tuning.max_live_sessions),
            busy: crate::busy::Busy::default(),
            settings_lock: tokio::sync::Mutex::new(()),
            store,
            events,
            providers,
            data_dir,
            tuning,
            actors: Mutex::new(HashMap::new()),
            limits,
            limits_file: Default::default(),
            limits_asked: Default::default(),
            map: Default::default(),
            issues: Default::default(),
            jobs: Default::default(),
            icons: Default::default(),
            team_locks: Default::default(),
            merging: Default::default(),
            checked: Default::default(),
            checking: Default::default(),
            plan_lock: Default::default(),
            main_lock: tokio::sync::Mutex::new(()),
            variants_lock: tokio::sync::Mutex::new(()),
            commands: Mutex::new(HashMap::new()),
            previews: crate::preview::Previews::default(),
            agent_preview: Default::default(),
            placed: Default::default(),
            plugins,
            runs: Default::default(),
            asks_lock: Default::default(),
            port: std::sync::atomic::AtomicU16::new(0),
            stopping: AtomicBool::new(false),
            saved_point_warned: AtomicBool::new(false),
        })
    }

    /// Wait for a thread's turn to change its team of runs (see `team_locks`).
    pub async fn team_lock(&self, thread_id: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let lock = {
            let mut all = self.team_locks.lock().unwrap_or_else(|p| p.into_inner());
            all.retain(|_, l| l.strong_count() > 0);
            match all.get(thread_id).and_then(std::sync::Weak::upgrade) {
                Some(lock) => lock,
                None => {
                    let lock = Arc::new(tokio::sync::Mutex::new(()));
                    all.insert(thread_id.to_owned(), Arc::downgrade(&lock));
                    lock
                }
            }
        };
        lock.lock_owned().await
    }

    /// The engine has been told to stop: nothing new is started.
    pub fn is_stopping(&self) -> bool {
        self.stopping.load(Ordering::SeqCst)
    }

    fn actors(&self) -> std::sync::MutexGuard<'_, HashMap<String, actor::Handle>> {
        self.actors.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The thread's actor, started if it has none.
    pub fn actor(self: &Arc<Self>, thread_id: &str) -> Result<mpsc::Sender<Cmd>, ApiError> {
        if self.stopping.load(Ordering::SeqCst) {
            return Err(ApiError::conflict("The app is shutting down."));
        }
        let mut actors = self.actors();
        if let Some(h) = actors.get(thread_id) {
            if !h.tx.is_closed() {
                return Ok(h.tx.clone());
            }
        }
        let handle = actor::spawn(self.clone(), thread_id.to_owned());
        let tx = handle.tx.clone();
        actors.insert(thread_id.to_owned(), handle);
        Ok(tx)
    }

    /// The thread's actor if it has one running.
    pub fn existing_actor(&self, thread_id: &str) -> Option<mpsc::Sender<Cmd>> {
        self.actors()
            .get(thread_id)
            .filter(|h| !h.tx.is_closed())
            .map(|h| h.tx.clone())
    }

    /// Every thread's actor that is running.
    pub fn all_actors(&self) -> Vec<mpsc::Sender<Cmd>> {
        let actors = self.actors();
        let open = actors.values().filter(|h| !h.tx.is_closed());
        open.map(|h| h.tx.clone()).collect()
    }

    /// How long an actor has to stop: its provider's grace to end the turn and to send what
    /// is left, then closing the session and the saved point after the turn.
    fn stop_limit(&self) -> Duration {
        self.tuning.interrupt_grace * 2 + ACTOR_WIND_DOWN
    }

    /// Stop a thread's actor (its turn interrupted, its session closed) and wait for it.
    pub async fn stop_actor(&self, thread_id: &str) {
        let handle = self.actors().remove(thread_id);
        if let Some(handle) = handle {
            handle.stop(self.stop_limit()).await;
        }
    }

    /// Stop every actor and wait for them all, at most `limit` in all: then every actor
    /// still running is cut off, which drops its session and with it the agent's whole
    /// process tree.
    pub async fn stop(&self, limit: Duration) {
        self.stopping.store(true, Ordering::SeqCst);
        self.runs.stop_all();
        self.plugins.stop();
        let handles: Vec<_> = self.actors().drain().map(|(_, h)| h).collect();
        let aborts: Vec<_> = handles.iter().map(|h| h.abort_handle()).collect();
        let each = self.stop_limit().min(limit);
        let all = futures::future::join_all(handles.into_iter().map(|h| h.stop(each)));
        if tokio::time::timeout(limit, all).await.is_err() {
            tracing::warn!("threads did not stop in time; their agents are ended now");
            for a in aborts {
                a.abort();
            }
        }
    }

    pub fn port(&self) -> u16 {
        self.port.load(Ordering::Relaxed)
    }

    pub fn set_port(&self, port: u16) {
        self.port.store(port, Ordering::Relaxed);
    }

    /// The permission rules a thread's agent is given: the ones for every project and the
    /// ones of the thread's own project. None when they cannot be read: a turn is not held
    /// up over them, and the agent then asks as its access level says.
    pub async fn rules_for(&self, thread: &Thread) -> pp_protocol::PermissionRules {
        // Written for work on files, which the browser's chat does none of.
        if crate::web_chat::is_chat(thread) {
            return Default::default();
        }
        let all = match self.store.settings().await {
            Ok(s) => s.permission_rules,
            Err(_) => Default::default(),
        };
        let rules = match self.store.project(&thread.project_id).await {
            Ok(Some(p)) => all.with(&p.permission_rules),
            _ => all,
        };
        // Nor before using the tabs its project is tied to: the app asks at the moment
        // something would be sent, and signs in and pays for nobody.
        let tabs = crate::web_chat::NO_ASK_TOOLS
            .iter()
            .filter(|_| self.placed.has(&thread.id))
            .map(|t| format!("mcp__{}__{t}", crate::web_chat::SERVER_NAME));
        // The project's map changes nothing in the project: no agent asks before reading it.
        let rules = rules.with(&pp_protocol::PermissionRules {
            allow: crate::map::TOOLS
                .iter()
                .map(|t| format!("mcp__{}__{t}", crate::map::SERVER_NAME))
                .chain(tabs)
                .chain(self.plugins.no_ask(thread))
                .collect(),
            ..Default::default()
        });
        // The team's tools that only look (wait for a helper, list the team) need no yes:
        // asking each time an agent waits would stop the work for nothing. Handing a task
        // over still asks. Only for a thread that has a team to lead.
        if crate::team::may_lead(thread) && !crate::team::team_for(self, thread).await.is_empty() {
            // An agent that only coordinates hands work out unasked and cannot edit.
            let leads = crate::team::led(self, thread).await;
            let lead_tools: &[&str] = if leads {
                crate::team::LEAD_NO_ASK_TOOLS
            } else {
                &[]
            };
            return rules.with(&pp_protocol::PermissionRules {
                allow: crate::team::NO_ASK_TOOLS
                    .iter()
                    .chain(lead_tools)
                    .map(|t| format!("mcp__{}__{t}", crate::team::SERVER_NAME))
                    .collect(),
                deny: if leads {
                    // One that may not edit is denied its edit tools as well.
                    let edits: &[&str] = if crate::team::hands_off(self, thread).await {
                        crate::team::LEAD_DENIED_EDITS
                    } else {
                        &[]
                    };
                    crate::team::LEAD_DENIED
                        .iter()
                        .chain(edits)
                        .map(|t| (*t).to_owned())
                        .collect()
                } else {
                    Vec::new()
                },
                ..Default::default()
            });
        }
        rules
    }

    /// The hooks a thread's agent is given: the ones for every project, then the project's.
    pub async fn hooks_for(&self, thread: &Thread) -> Vec<pp_protocol::Hook> {
        if crate::web_chat::is_chat(thread) {
            return Vec::new();
        }
        let mut all = match self.store.settings().await {
            Ok(s) => s.hooks,
            Err(_) => Vec::new(),
        };
        if let Ok(Some(p)) = self.store.project(&thread.project_id).await {
            all.extend(p.hooks);
        }
        all
    }

    /// Change a thread, stamp it, and tell the UI. `None` if it is gone.
    pub async fn change_thread<F>(
        &self,
        thread_id: &str,
        change: F,
    ) -> Result<Option<Thread>, ApiError>
    where
        F: FnOnce(&mut Thread) + Send + 'static,
    {
        self.change_thread_as(thread_id, true, change).await
    }

    /// Change something about a thread that is not activity in it (its name, a setting,
    /// read or unread, archived): the UI is told, but the thread keeps its place in the
    /// order of recent work.
    pub async fn adjust_thread<F>(
        &self,
        thread_id: &str,
        change: F,
    ) -> Result<Option<Thread>, ApiError>
    where
        F: FnOnce(&mut Thread) + Send + 'static,
    {
        self.change_thread_as(thread_id, false, change).await
    }

    async fn change_thread_as<F>(
        &self,
        thread_id: &str,
        stamp: bool,
        change: F,
    ) -> Result<Option<Thread>, ApiError>
    where
        F: FnOnce(&mut Thread) + Send + 'static,
    {
        let now = now_ms();
        let thread = self
            .store
            .update_thread(thread_id, move |t| {
                change(t);
                if stamp {
                    t.updated_at = now;
                }
            })
            .await?;
        if let Some(t) = &thread {
            self.events.emit::<ThreadUpdated>(t);
        }
        Ok(thread)
    }

    pub async fn thread(&self, thread_id: &str) -> Result<Thread, ApiError> {
        self.store
            .thread(thread_id)
            .await?
            .ok_or_else(|| ApiError::not_found("That thread doesn't exist any more."))
    }

    pub async fn project(&self, project_id: &str) -> Result<Project, ApiError> {
        let p = self
            .store
            .project(project_id)
            .await?
            .ok_or_else(|| ApiError::not_found("That project doesn't exist any more."))?;
        Ok(self.fill_project(p).await)
    }

    pub async fn projects(&self) -> Result<Vec<Project>, ApiError> {
        let mut out = Vec::new();
        for p in self.store.projects().await? {
            // The browser side's chats are not a project of the person's.
            if p.id == pp_protocol::api::browser::BROWSER_PROJECT {
                continue;
            }
            out.push(self.fill_project(p).await);
        }
        Ok(out)
    }

    /// What is not kept of a project but read off its folder.
    pub async fn fill_project(&self, p: Project) -> Project {
        let mut p = fill_project(p).await;
        p.icon = self.icons.version(&p.id);
        p
    }

    /// Send the whole list (`projects.changed`).
    pub async fn emit_projects(&self) {
        match self.projects().await {
            Ok(projects) => self
                .events
                .emit::<ProjectsChanged>(&ProjectsListResult { projects }),
            Err(e) => tracing::error!("projects.changed not sent: {e}"),
        }
    }

    /// Tell the UI what waits in a thread now (`thread.queued`), from the store.
    pub async fn emit_queued(&self, thread_id: &str) {
        match self.store.queued(thread_id).await {
            Ok(list) => self.events.emit::<ThreadQueued>(&ThreadQueuedEvent {
                thread_id: thread_id.to_owned(),
                queued: list.into_iter().map(queued_message).collect(),
            }),
            Err(e) => tracing::error!("thread.queued not sent: {e}"),
        }
    }

    /// Log that saved points could not be taken: loudly the first time, quietly after.
    pub fn saved_point_failed(&self, why: &ApiError) {
        if !self.saved_point_warned.swap(true, Ordering::SeqCst) {
            tracing::warn!("saved points can't be taken, turns go on without them: {why}");
        } else {
            tracing::debug!("saved point not taken: {why}");
        }
    }
}

/// A waiting message as the UI sees it.
pub fn queued_message(q: QueuedTurn) -> QueuedMessage {
    QueuedMessage {
        turn_id: q.turn_id,
        thread_id: q.thread_id,
        input: q.input,
        created_at: q.created_at,
        held: q.held,
    }
}

/// A project as the UI sees it: whether its folder is there and is a git repository, looked
/// at now.
async fn fill_project(mut p: Project) -> Project {
    let path = PathBuf::from(&p.path);
    p.exists = is_dir(&path).await;
    p.is_git = p.exists && pp_git::is_repo(&path).await;
    p
}

pub async fn is_dir(path: &Path) -> bool {
    tokio::fs::metadata(path)
        .await
        .map(|m| m.is_dir())
        .unwrap_or(false)
}

/// Send a command that carries a reply channel and wait for the answer.
pub async fn ask<T>(
    tx: &mpsc::Sender<Cmd>,
    make: impl FnOnce(oneshot::Sender<T>) -> Cmd,
) -> Result<T, ApiError> {
    let (reply, rx) = oneshot::channel();
    let gone = || ApiError::internal("The thread stopped before it could answer. Try again.");
    tx.send(make(reply)).await.map_err(|_| gone())?;
    match tokio::time::timeout(ACTOR_ANSWER, rx).await {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(_)) => Err(gone()),
        Err(_) => Err(ApiError::internal(
            "The thread is busy and did not answer in time. Try again.",
        )),
    }
}
