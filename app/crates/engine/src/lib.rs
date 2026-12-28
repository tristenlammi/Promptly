//! The engine: everything behind the UI.
//!
//! It owns the database, runs each thread's agent session, and serves the API of
//! `pp-protocol` on a loopback WebSocket. The desktop shell starts it in its own process;
//! `pp-engine` (crate `pp-engine-bin`) is the same thing with no window, for development and
//! tests.
//!
//! * [`start`] opens the store, sweeps up what the last run left running, builds the
//!   [`Router`] (the engine's own areas plus [`wire_areas`]) and serves it.
//! * `api/` serves `app.*`, `settings.*`, `projects.*`, `threads.*`, `turns.*` and
//!   `checkpoints.*`.
//! * `actor` runs one task per thread that has work: its agent session and its turns.
//! * `server` is the socket: token, origin, frames.

mod actor;
mod agent_preview;
mod api;
mod asks;
mod attachments;
mod auth;
mod awake;
pub mod away;
pub mod bridge;
mod brief;
mod busy;
mod copies;
mod core;
mod done;
// Sealing for one Windows user, shared with Promptly Passwords for Windows. One source.
#[cfg(windows)]
#[rustfmt::skip]
#[path = "../../../../passwords/desktop/native/src/dpapi.rs"]
mod dpapi;
mod grants;
mod icons;
mod issues;
mod jobs;
mod kinds;
mod limits;
mod look;
mod map;
mod merge_patch;
mod plan_limit;
mod plugins;
mod preview;
pub mod redact;
mod resume;
mod running;
mod runs;
mod saved;
mod server;
mod sessions;
mod setup;
mod shellread;
mod skills;
mod team;
mod timeline;
mod util;
mod variants;
mod web_chat;
mod workspaces;
mod worktree_tidy;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use pp_providers::Registry;
use pp_rpc::{Ctx, Events, Router};

pub use crate::core::Tuning;

#[derive(Clone)]
pub struct EngineConfig {
    /// Where the database, saved points, worktrees and attachments live. Made if missing.
    pub data_dir: PathBuf,
    /// The loopback port to listen on. `0` lets the system choose.
    pub port: u16,
    /// What a connection must present. `None` makes a random one.
    pub token: Option<String>,
    pub providers: Registry,
    /// A built UI to serve at `/` (so the app can be opened in a browser). The desktop shell
    /// bundles the UI itself and leaves this out.
    pub ui_dir: Option<PathBuf>,
}

/// A started engine. Dropping it does not stop it; call [`Running::stop`].
pub struct Running {
    pub port: u16,
    pub token: String,
    engine: Arc<core::Engine>,
    router: Arc<Router>,
    shared: server::Shared,
    server: server::Handle,
    terminals: pp_terminal::Terminals,
}

impl Running {
    /// `ws://127.0.0.1:<port>/ws?token=<token>`
    pub fn ws_url(&self) -> String {
        format!("ws://127.0.0.1:{}/ws?token={}", self.port, self.token)
    }

    /// The protocol's methods that nobody serves (the areas still to be built).
    pub fn missing_methods(&self) -> Vec<&'static str> {
        self.router.missing()
    }

    /// The way in for the person when they are not at this computer.
    pub fn away(&self) -> away::Away {
        away::Away::new(
            self.engine.clone(),
            self.shared.clone(),
            self.server.stopping(),
        )
    }

    /// Remove the old worktrees that are safe to remove, as if it were `now` (milliseconds).
    /// The engine does this by itself now and then; tests ask for it.
    pub async fn tidy_worktrees(&self, now: i64) -> usize {
        worktree_tidy::sweep(&self.engine, now).await
    }

    /// Whether any repeat job is switched on, so that the app has a reason to stay.
    pub fn has_jobs(&self) -> bool {
        self.engine.jobs.any_on()
    }

    /// Projects was turned off in the app, or on again: while it is off no repeat job starts.
    pub fn rest_jobs(&self, rest: bool) {
        self.engine
            .jobs
            .resting
            .store(rest, std::sync::atomic::Ordering::Relaxed);
    }

    /// Whether the person has any project here.
    pub async fn has_projects(&self) -> bool {
        self.engine.projects().await.is_ok_and(|p| !p.is_empty())
    }

    /// Start the repeat jobs that are due, as if it were `now` (milliseconds). The engine
    /// looks by itself all the time; tests ask for it.
    pub async fn start_due_jobs(&self, now: i64) {
        jobs::start_due(&self.engine, now).await;
    }

    /// How many agent sessions are open now.
    pub fn live_sessions(&self) -> usize {
        self.engine.sessions.count()
    }

    /// Stop taking connections, stop every running turn, close every agent session and
    /// terminal, and return when nothing of the engine's is left running. Takes at most
    /// [`STOP_LIMIT`] in all (the desktop shell gives the engine 10 s): what has not ended by
    /// then is killed, process trees and all.
    pub async fn stop(self) {
        self.server.begin_stop();
        // Which threads were at work is written down first: stopping them politely leaves
        // no other trace that it was the app's closing that ended them.
        resume::remember(&self.engine).await;
        // Turns get most of the time to end politely; then their agents are killed.
        self.engine.stop(STOP_LIMIT - Duration::from_secs(2)).await;
        // The person's shells, and everything started in them.
        if tokio::time::timeout(Duration::from_millis(1500), self.terminals.close_all())
            .await
            .is_err()
        {
            tracing::warn!("terminals did not close in time");
        }
        self.server.finish(Duration::from_millis(500)).await;
        tracing::info!("engine stopped");
    }
}

/// The longest [`Running::stop`] takes.
pub const STOP_LIMIT: Duration = Duration::from_secs(8);

/// Open the database, mark turns that were running when the app last stopped as interrupted,
/// bind the socket and start serving.
pub async fn start(config: EngineConfig) -> anyhow::Result<Running> {
    start_tuned(config, Tuning::default()).await
}

/// [`start`] with other time limits (tests use short ones).
pub async fn start_tuned(config: EngineConfig, tuning: Tuning) -> anyhow::Result<Running> {
    let token = match config.token {
        Some(t) if t.trim().is_empty() => anyhow::bail!("The token can't be empty."),
        Some(t) => t,
        None => util::random_token(),
    };
    let data_dir = std::path::absolute(&config.data_dir)?;
    std::fs::create_dir_all(&data_dir).map_err(|e| {
        anyhow::anyhow!(
            "The data folder {} could not be made: {e}",
            data_dir.display()
        )
    })?;
    let store = pp_store::Store::open(&data_dir).await?;
    pp_providers::set_cache_dir(&data_dir);
    let swept = store.sweep(util::now_ms()).await?;
    // What a crash left running, and what a polite stop wrote down.
    let mut cut_off = swept.cut_off.clone();
    for id in resume::recall(&data_dir) {
        if !cut_off.contains(&id) {
            cut_off.push(id);
        }
    }
    if swept != pp_store::Swept::default() {
        tracing::info!(
            "left over from the last run: {} turns interrupted, {} items cancelled, {} threads set idle",
            swept.turns,
            swept.items,
            swept.threads
        );
    }

    let events = Events::new();
    let engine = core::Engine::new(
        store,
        events.clone(),
        config.providers.clone(),
        data_dir.clone(),
        tuning,
    );
    let ctx = Ctx {
        events: events.clone(),
        workspaces: Arc::new(workspaces::EngineWorkspaces::new(&engine)),
        data_dir: data_dir.clone(),
    };
    let mut router = Router::new();
    api::register(&mut router, &engine);
    let terminals = wire_areas(&mut router, &ctx, config.providers.clone());
    let router = Arc::new(router);

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", config.port))
        .await
        .map_err(|e| anyhow::anyhow!("Port {} could not be opened: {e}", config.port))?;
    let port = listener.local_addr()?.port();
    let shared = server::Shared {
        token: Arc::from(token.as_str()),
        router: router.clone(),
        events,
    };
    let server = server::spawn(
        listener,
        shared.clone(),
        config.ui_dir.clone(),
        agent_preview::routes(engine.clone())
            .merge(team::routes(engine.clone()))
            .merge(map::routes(engine.clone()))
            .merge(web_chat::routes(engine.clone()))
            .merge(plugins::routes(engine.clone())),
    );
    engine.set_port(port);
    awake::watch(&engine);
    worktree_tidy::watch(&engine);
    issues::watch(&engine);
    limits::watch(&engine);
    jobs::watch(&engine);
    icons::watch(&engine);
    plugins::watch(&engine);
    resume::after_restart(&engine, cut_off);
    tracing::info!("engine listening on 127.0.0.1:{port}");
    Ok(Running {
        port,
        token,
        engine,
        router,
        shared,
        server,
        terminals,
    })
}

/// The areas that serve their own part of the API. The engine itself serves `app.*`,
/// `settings.*`, `projects.*`, `threads.*`, `turns.*` and `checkpoints.*`. Answers the
/// terminals' handle, whose `close_all` ends every shell at shutdown.
pub fn wire_areas(router: &mut Router, ctx: &Ctx, providers: Registry) -> pp_terminal::Terminals {
    pp_providers::register(router, ctx, providers);
    pp_git::register(router, ctx);
    pp_files::register(router, ctx);
    pp_terminal::register_with(router, ctx)
}
