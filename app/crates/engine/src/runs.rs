//! The app being built, started by this app for an agent that asks (the `run` tool).
//!
//! The person says once, in the project's setup, how the app is run (`npm run dev -- --port
//! {port}`). An agent that wants to see its work then asks for the app to be started: it is
//! started from the agent's own folder (a helper's own copy of the project), on a port that
//! is free, so several copies run side by side without each agent finding a port and a
//! command of its own. A project with no command set, whose folder has an `index.html`, has
//! its files served as they are.
//!
//! A command may also name `{data}`: each copy then keeps its data in a folder of its own, so
//! that a helper trying something out does not touch what the person sees. Where a project
//! has no command yet, the agent the person talks to works one out, and it is kept for
//! everybody once the app has been seen to start with it ([`Runs::learn`]).
//!
//! What was started is stopped when the agent asks, when a helper's turn ends, when its
//! thread is deleted, and when the app closes. Everything listens on this computer only.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::extract::Request;
use axum::http::{header, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use pp_protocol::api::projects::AppKind;
use pp_protocol::api::running::RunningServer;
use pp_protocol::api::threads::{Thread, WorkspaceKind};
use tokio::io::AsyncReadExt;

use crate::auth::host_allowed;
use crate::core::Engine;
use crate::util::clip;

/// How long one ask waits for a started app to answer. An agent's program gives up on a tool
/// call after about a minute; an app that takes longer (it is being compiled) goes on
/// starting, and is asked for again.
const START_WAIT: Duration = Duration::from_secs(45);
/// How long the person waits for it in one go.
const PERSON_WAIT: Duration = Duration::from_secs(5 * 60);
/// An app that has not answered after this long never will.
const GIVE_UP: Duration = Duration::from_secs(10 * 60);
/// How long a program with a window of its own has to stay running to have started.
const WINDOW_STAYS: Duration = Duration::from_secs(8);
/// The longest start command that is kept.
const MAX_COMMAND: usize = 2_000;
/// How long the app's own port is waited for before a port it printed is tried instead.
const OWN_PORT_FIRST: Duration = Duration::from_secs(4);
/// The most apps kept running at once; the oldest is stopped for a new one.
const MOST: usize = 8;
/// The most of what an app printed that is kept: its end.
const SAID_KEPT: usize = 30_000;
/// The most of it handed to an agent in one answer.
const SAID_SHOWN: usize = 3_000;

enum Kind {
    /// The person's command and everything it started; ended when this is dropped.
    Program(Program),
    /// The folder's files, served by the engine itself.
    Files(tokio::task::JoinHandle<()>),
}

struct Run {
    project_id: String,
    port: u16,
    /// Where it answers. `None` while it is starting, and for one with its own window.
    url: Option<String>,
    /// It has not answered yet.
    starting: bool,
    /// The commit its folder was at when it was started.
    head: Option<String>,
    /// How it was started, in words.
    how: String,
    said: Arc<Mutex<String>>,
    started: Instant,
    kind: Kind,
}

impl Drop for Run {
    fn drop(&mut self) {
        if let Kind::Files(task) = &self.kind {
            task.abort();
        }
    }
}

impl Run {
    fn alive(&mut self) -> bool {
        match &mut self.kind {
            Kind::Program(p) => matches!(p.tree.child.try_wait(), Ok(None)),
            Kind::Files(task) => !task.is_finished(),
        }
    }

    fn said(&self) -> String {
        let said = self.said.lock().unwrap_or_else(PoisonError::into_inner);
        plain(&said)
    }
}

#[derive(Default)]
pub struct Runs {
    by_thread: Mutex<HashMap<String, Run>>,
}

/// What an app printed, without the codes that colour it in a terminal.
fn plain(said: &str) -> String {
    static CODES: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let codes = CODES
        .get_or_init(|| regex::Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]").expect("a fixed pattern"));
    codes.replace_all(said, "").into_owned()
}

/// The end of what an app printed, for an agent to read.
fn end_of(said: &str) -> String {
    let said = said.trim();
    if said.is_empty() {
        return "It printed nothing.".to_owned();
    }
    let from = said.len().saturating_sub(SAID_SHOWN);
    let from = (from..said.len())
        .find(|i| said.is_char_boundary(*i))
        .unwrap_or(said.len());
    format!("The end of what it printed:\n{}", &said[from..])
}

/// The ports on this computer an app said it answers at, in the order it said them.
fn ports_said(said: &str) -> Vec<u16> {
    static ADDRESS: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let address = ADDRESS.get_or_init(|| {
        regex::Regex::new(r"(?:localhost|127\.0\.0\.1|\[::1\]):(\d{2,5})").expect("a fixed pattern")
    });
    let mut ports = Vec::new();
    for found in address.captures_iter(said) {
        if let Ok(port) = found[1].parse::<u16>() {
            if port != 0 && !ports.contains(&port) {
                ports.push(port);
            }
        }
    }
    ports
}

/// The command with the port written where `{port}` stands.
pub fn with_port(command: &str, port: u16) -> String {
    command.replace("{port}", &port.to_string())
}

/// The command with the folder for this copy's data written where `{data}` stands, in quotes
/// when it needs them.
fn with_data(command: &str, folder: &Path) -> String {
    let path = folder.display().to_string();
    let quoted = if path.contains(' ') {
        format!("\"{path}\"")
    } else {
        path
    };
    command
        .replace("\"{data}\"", "{data}")
        .replace("'{data}'", "{data}")
        .replace("{data}", &quoted)
}

/// Whose data a copy of the app keeps: the project's own folder has one, which outlives any
/// conversation, and every other copy, and every helper, has its own.
fn data_of(thread: &Thread) -> &str {
    if thread.helper.is_some()
        || thread.side_of.is_some()
        || thread.workspace.kind == WorkspaceKind::Worktree
    {
        &thread.id
    } else {
        &thread.project_id
    }
}

fn data_folder(engine: &Engine, whose: &str) -> PathBuf {
    engine.data_dir.join("run-data").join(whose)
}

/// What a page answers when it is asked for in plain words but takes only encrypted ones.
async fn only_https(port: u16) -> bool {
    use tokio::io::AsyncWriteExt;
    let ask = async {
        let mut to = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .ok()?;
        to.write_all(b"GET / HTTP/1.0\r\nHost: localhost\r\n\r\n")
            .await
            .ok()?;
        let mut said = vec![0u8; 600];
        let n = to.read(&mut said).await.ok()?;
        let said = String::from_utf8_lossy(&said[..n]).to_lowercase();
        Some(said.contains(" 400 ") && said.contains("https"))
    };
    tokio::time::timeout(Duration::from_secs(2), ask)
        .await
        .ok()
        .flatten()
        .unwrap_or(false)
}

async fn free_port() -> Result<u16, String> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| format!("No free port could be found: {e}"))?;
    listener
        .local_addr()
        .map(|a| a.port())
        .map_err(|e| format!("No free port could be found: {e}"))
}

async fn answers(port: u16) -> bool {
    for host in ["127.0.0.1", "::1"] {
        let tried = tokio::time::timeout(
            Duration::from_millis(250),
            tokio::net::TcpStream::connect((host, port)),
        )
        .await;
        if matches!(tried, Ok(Ok(_))) {
            return true;
        }
    }
    false
}

/// Keep what a started program prints, its end at most.
fn keep<R>(pipe: Option<R>, said: Arc<Mutex<String>>)
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    let Some(mut pipe) = pipe else {
        return;
    };
    tokio::spawn(async move {
        let mut chunk = vec![0u8; 8 * 1024];
        loop {
            match pipe.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut said = said.lock().unwrap_or_else(PoisonError::into_inner);
                    said.push_str(&String::from_utf8_lossy(&chunk[..n]));
                    if said.len() > SAID_KEPT * 2 {
                        let from = said.len() - SAID_KEPT;
                        let from = (from..said.len())
                            .find(|i| said.is_char_boundary(*i))
                            .unwrap_or(said.len());
                        said.drain(..from);
                    }
                }
            }
        }
    });
}

/// A command that was started, and what it has printed.
struct Program {
    port: u16,
    line: String,
    said: Arc<Mutex<String>>,
    tree: pp_proc::Tree,
    began: Instant,
}

/// How a started program stands after it has been waited for.
#[derive(Debug, PartialEq)]
enum Stands {
    /// It answers on this port.
    At(u16),
    /// It runs and has a window of its own.
    Window,
    /// It still runs and has not answered yet.
    Starting,
}

impl Program {
    async fn start(command: &str, folder: &Path) -> Result<Self, String> {
        let port = free_port().await?;
        let line = with_port(command, port);
        let mut cmd = if cfg!(windows) {
            tokio::process::Command::new("cmd")
        } else {
            tokio::process::Command::new("sh")
        };
        // cmd reads its line by rules of its own: it is handed over as it stands, or a
        // quote in it would reach the program as something else.
        #[cfg(windows)]
        cmd.raw_arg(format!("/S /C \"{line}\""));
        #[cfg(not(windows))]
        cmd.arg("-c").arg(&line);
        cmd.current_dir(folder)
            .env("PORT", port.to_string())
            // A dev server must not open a browser window on the person's screen.
            .env("BROWSER", "none")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut tree =
            pp_proc::Tree::spawn(&mut cmd).map_err(|e| format!("It could not be started: {e}"))?;
        let said = Arc::new(Mutex::new(String::new()));
        keep(tree.child.stdout.take(), said.clone());
        keep(tree.child.stderr.take(), said.clone());
        Ok(Self {
            port,
            line,
            said,
            tree,
            began: Instant::now(),
        })
    }

    fn printed(&self) -> String {
        plain(&self.said.lock().unwrap_or_else(PoisonError::into_inner))
    }

    /// Wait at most `wait` until it answers, or has stayed running when it has a window of
    /// its own. Err: it ended, or never will answer; in words for whoever started it.
    async fn stands(
        &mut self,
        engine_port: u16,
        wait: Duration,
        window: bool,
    ) -> Result<Stands, String> {
        let asked = Instant::now();
        loop {
            if answers(self.port).await {
                return Ok(Stands::At(self.port));
            }
            // An app that takes no port from its command or from PORT says where it is.
            if self.began.elapsed() >= OWN_PORT_FIRST {
                for other in ports_said(&self.printed()) {
                    if other != self.port && other != engine_port && answers(other).await {
                        return Ok(Stands::At(other));
                    }
                }
            }
            if let Ok(Some(status)) = self.tree.child.try_wait() {
                // What it wrote last may still be on its way.
                tokio::time::sleep(Duration::from_millis(200)).await;
                return Err(format!(
                    "The app did not stay running: `{}` ended with {status}. {}",
                    self.line,
                    end_of(&self.printed())
                ));
            }
            if window && self.began.elapsed() >= WINDOW_STAYS {
                return Ok(Stands::Window);
            }
            if self.began.elapsed() >= GIVE_UP {
                self.tree.kill();
                return Err(format!(
                    "Nothing answered on port {} after {}, so it was stopped. The command is `{}`. It must start the app on the port it is given: {{port}} in the command is replaced with it, and the PORT environment variable holds it. {}",
                    self.port,
                    crate::util::spoken_duration(GIVE_UP),
                    self.line,
                    end_of(&self.printed())
                ));
            }
            if asked.elapsed() >= wait {
                return Ok(Stands::Starting);
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }
}

/// A door for one folder's files: only for requests that name this computer, and nothing
/// from a folder or file whose name starts with a dot (`.git`, `.env`).
async fn guard(request: Request, next: Next) -> Response {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok());
    if !host_allowed(host) {
        return StatusCode::MISDIRECTED_REQUEST.into_response();
    }
    let path = request.uri().path().to_ascii_lowercase();
    if path.contains("/.") || path.contains("%2e") || path.contains('\\') || path.contains("%5c") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut response = next.run(request).await;
    // The files change as the agent works: a reload shows them as they are now.
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn serve_files(folder: PathBuf) -> Result<(u16, tokio::task::JoinHandle<()>), String> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| format!("No port could be opened for the files: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("No port could be opened for the files: {e}"))?
        .port();
    let app = axum::Router::new()
        .fallback_service(tower_http::services::ServeDir::new(folder))
        .layer(axum::middleware::from_fn(guard));
    let task = tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, app).await {
            tracing::warn!("a project's files stopped being served: {e}");
        }
    });
    Ok((port, task))
}

impl Runs {
    fn all(&self) -> std::sync::MutexGuard<'_, HashMap<String, Run>> {
        self.by_thread
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Start the app from the thread's folder, or say where it runs already. `restart`
    /// starts it afresh. Both answers are words for the agent.
    pub async fn start(
        &self,
        engine: &Engine,
        thread: &Thread,
        restart: bool,
    ) -> Result<String, String> {
        let setup = engine
            .project(&thread.project_id)
            .await
            .ok()
            .map(|p| p.setup);
        let kind = setup.as_ref().and_then(|s| s.app_kind);
        let command = setup
            .and_then(|s| s.run_command)
            .map(|c| c.trim().to_owned())
            .filter(|c| !c.is_empty());
        if let (Some(AppKind::Cli), Some(line)) = (kind, &command) {
            return Err(format!(
                "This is a program used from a terminal, so there is nothing to keep running. Run it yourself from your folder, in a way that ends by itself, with a data folder of your own if it keeps any: `{line}`"
            ));
        }
        self.launch(
            engine,
            thread,
            command.as_deref(),
            kind,
            restart,
            START_WAIT,
        )
        .await
    }

    async fn launch(
        &self,
        engine: &Engine,
        thread: &Thread,
        command: Option<&str>,
        kind: Option<AppKind>,
        restart: bool,
        wait: Duration,
    ) -> Result<String, String> {
        let ends = if thread.helper.is_some() {
            "It is stopped when you call the stop tool, and when your turn ends."
        } else {
            "It keeps running until you call the stop tool, so that the person can try it."
        };
        let folder = PathBuf::from(&thread.workspace.path);
        let head = pp_git::head(&folder).await;
        // One that was still starting is taken out to be waited for again.
        let mut again = None;
        {
            let mut all = self.all();
            let running = all.get_mut(&thread.id).is_some_and(|r| r.alive());
            if running && !restart {
                let run = &all[&thread.id];
                if !run.starting {
                    let old = if run.head != head {
                        " It was started before the newest commits in your folder: unless it reloads by itself, start it afresh to see them."
                    } else {
                        ""
                    };
                    return Ok(format!(
                        "The app is running already{} ({}).{old} {ends} Call run with restart: true to start it afresh.\n\n{}",
                        run.url
                            .as_ref()
                            .map(|u| format!(" at {u}"))
                            .unwrap_or_else(|| ", in a window of its own".to_owned()),
                        run.how,
                        end_of(&run.said())
                    ));
                }
                again = all.remove(&thread.id);
            } else {
                // What ran before ends here, with everything it started.
                all.remove(&thread.id);
            }
        }
        // It has no page of its own to answer with: a window opens instead.
        let window = matches!(
            kind,
            Some(AppKind::Desktop | AppKind::Game | AppKind::Phone)
        ) && !command.is_some_and(|c| c.contains("{port}"));
        let mut run = match (again, command) {
            (Some(run), _) => run,
            (None, Some(command)) => {
                let mut command = command.to_owned();
                if command.contains("{data}") {
                    let data = data_folder(engine, data_of(thread));
                    tokio::fs::create_dir_all(&data)
                        .await
                        .map_err(|e| format!("A folder for its data could not be made: {e}"))?;
                    command = with_data(&command, &data);
                }
                let program = Program::start(&command, &folder).await?;
                Run {
                    project_id: thread.project_id.clone(),
                    port: program.port,
                    url: None,
                    starting: true,
                    head,
                    how: format!("started with `{}` in your folder", program.line),
                    said: program.said.clone(),
                    started: program.began,
                    kind: Kind::Program(program),
                }
            }
            (None, None) if folder.join("index.html").is_file() => {
                let (port, task) = serve_files(folder).await?;
                Run {
                    project_id: thread.project_id.clone(),
                    port,
                    url: Some(format!("http://localhost:{port}")),
                    starting: false,
                    head,
                    how: "the files of your folder, served as they are".to_owned(),
                    said: Arc::new(Mutex::new(String::new())),
                    started: Instant::now(),
                    kind: Kind::Files(task),
                }
            }
            (None, None) => return Err(no_command(&folder, thread, kind).await),
        };
        let mut words = String::new();
        if let Kind::Program(program) = &mut run.kind {
            // An Err drops the run, and with it everything it started.
            match program.stands(engine.port(), wait, window).await? {
                Stands::At(port) => {
                    run.port = port;
                    run.url = Some(format!("http://localhost:{port}"));
                    run.starting = false;
                    if only_https(port).await {
                        words.push_str(" It answers only over https, which neither the look tool nor the preview takes: start it with https turned off, if it can be.");
                    }
                }
                Stands::Window => run.starting = false,
                Stands::Starting => {}
            }
            words.push_str(&format!("\n\n{}", end_of(&program.printed())));
        }
        // Only the chat the person is in has their preview panel; a helper has none.
        let show = if thread.helper.is_none() && thread.side_of.is_none() {
            ", and to the preview_open tool when the person wants to see it: that shows it to them in the app"
        } else {
            ""
        };
        let answer = match (&run.url, run.starting) {
            (Some(url), _) => format!(
                "The app is running at {url} ({}). Give that address to the look tool{show}. {ends}{words}",
                run.how
            ),
            (None, true) => format!(
                "The app is still starting ({}): it has not answered yet, and goes on starting. Call run again in a moment for its address.{words}",
                run.how
            ),
            (None, false) => format!(
                "The app is running in a window of its own ({}), on the person's screen. {ends}{words}",
                run.how
            ),
        };
        let mut all = self.all();
        if all.len() >= MOST {
            let oldest = all
                .iter()
                .min_by_key(|(_, r)| r.started)
                .map(|(id, _)| id.clone());
            if let Some(id) = oldest {
                all.remove(&id);
            }
        }
        all.insert(thread.id.clone(), run);
        Ok(answer)
    }

    /// The person wants to try the app: started from the thread's folder, or afresh when the
    /// code has moved on since. The address, or none when it has a window of its own.
    pub async fn for_person(
        &self,
        engine: &Engine,
        thread: &Thread,
        restart: bool,
    ) -> Result<Option<String>, String> {
        let mut setup = engine
            .project(&thread.project_id)
            .await
            .map_err(|e| e.message)?
            .setup;
        let folder = Path::new(&thread.workspace.path);
        let mut command = setup
            .run_command
            .map(|c| c.trim().to_owned())
            .filter(|c| !c.is_empty());
        let page = folder.join("index.html");
        // Nobody has said how, and its files make it plain: tried, and kept when it works.
        let mut new = None;
        if command.is_none() && !page.is_file() {
            if let Some((run, kind)) = found(folder, setup.app_kind).await {
                setup.app_kind = Some(kind);
                command = Some(run.clone());
                new = Some((run, kind));
            }
        }
        if command.is_none() && !page.is_file() {
            return Err("The app does not know yet how this project is started. Ask the orchestrator to start it for you, or set a start command in the project's setup.".into());
        }
        let head = pp_git::head(Path::new(&thread.workspace.path)).await;
        let old = self
            .all()
            .get(&thread.id)
            .is_some_and(|r| r.head != head && !matches!(r.kind, Kind::Files(_)));
        self.launch(
            engine,
            thread,
            command.as_deref(),
            setup.app_kind,
            restart || old,
            PERSON_WAIT,
        )
        .await?;
        if let Some((run, kind)) = new {
            let kept = engine
                .store
                .update_project(&thread.project_id, move |p| {
                    p.setup.run_command = Some(run);
                    p.setup.app_kind = Some(kind);
                })
                .await;
            match kept {
                Ok(_) => engine.emit_projects().await,
                Err(e) => tracing::warn!("how the app is started was not kept: {e}"),
            }
        }
        let all = self.all();
        let run = all
            .get(&thread.id)
            .ok_or("The app was stopped again before it had started.")?;
        if run.starting {
            return Err("The app is still starting. Try again in a moment.".into());
        }
        Ok(run.url.clone())
    }

    /// The agent the person talks to found out how the app is started: it is started that
    /// way, and kept for the project when it runs. Every other agent then starts its own
    /// copy with the `run` tool.
    pub async fn learn(
        &self,
        engine: &Engine,
        thread: &Thread,
        command: &str,
        kind: Option<AppKind>,
    ) -> Result<String, String> {
        let command = command.trim().to_owned();
        let project = engine
            .project(&thread.project_id)
            .await
            .map_err(|e| e.message)?;
        let kind = kind.or(project.setup.app_kind);
        let nothing = kind == Some(AppKind::Library);
        if command.is_empty() && !nothing {
            return Err("Say how it is started: \"command\" is missing.".into());
        }
        if command.contains('\n') || command.chars().count() > MAX_COMMAND {
            return Err("The start command is one line. Put a longer one in a script of the project and start that.".into());
        }
        let mut said = String::new();
        if !nothing && kind != Some(AppKind::Cli) {
            said = self
                .launch(engine, thread, Some(&command), kind, true, START_WAIT)
                .await
                .map_err(|why| format!("Not kept, as the app did not start with it. {why}"))?;
            let port = self.all().get(&thread.id).map(|r| (r.port, r.starting));
            if let Some((port, false)) = port {
                if only_https(port).await {
                    self.stop(&thread.id);
                    return Err("Not kept: with that command the app answers only over https, which the look tool and the preview do not take. Find how https is turned off for work on this computer (a setting or an environment variable) and put it in the command.".into());
                }
            }
        }
        let kept = (!command.is_empty()).then(|| command.clone());
        engine
            .store
            .update_project(&project.id, move |p| {
                p.setup.run_command = kept;
                p.setup.app_kind = kind;
            })
            .await
            .map_err(|e| format!("It could not be kept: {e}"))?;
        engine.emit_projects().await;
        if nothing {
            return Ok("Kept: this project has nothing to start.".into());
        }
        let shared = if command.contains("{data}") || kind == Some(AppKind::Cli) {
            ""
        } else {
            " If the app keeps data in a folder or a file, call this again with {data} where that folder goes, so that helpers trying things out do not touch the person's data."
        };
        Ok(format!(
            "Kept for this project: `{command}`. Every helper now starts a copy of its own with the run tool.{shared}\n\n{said}"
        ))
    }

    /// A line for the coordinator while nobody knows how the app is started.
    pub async fn unknown(&self, engine: &Engine, thread: &Thread) -> Option<String> {
        let setup = engine.project(&thread.project_id).await.ok()?.setup;
        let folder = Path::new(&thread.workspace.path);
        if setup.run_command.is_some()
            || setup.app_kind == Some(AppKind::Library)
            || folder.join("index.html").is_file()
        {
            return None;
        }
        Some(format!(
            "This project has no start command yet, so neither the person nor a helper can start the app. As soon as there is something to start, work the command out and keep it with the how_to_run tool of the project server, before you hand out work that has to see the app.{}",
            guessed(folder, setup.app_kind).await
        ))
    }

    /// Where the app a thread started answers, while it is running.
    pub fn url_of(&self, thread_id: &str) -> Option<String> {
        let mut all = self.all();
        let run = all.get_mut(thread_id)?;
        run.alive().then(|| run.url.clone()).flatten()
    }

    /// Stop what a thread's agent started. False when it had nothing running.
    pub fn stop(&self, thread_id: &str) -> bool {
        self.all().remove(thread_id).is_some()
    }

    /// Stop what a thread had running and put its own data away: a helper's turn has ended,
    /// or the thread is gone. The project's own data is nobody's to put away here.
    pub fn clear(&self, engine: &Engine, thread: &Thread) {
        self.stop(&thread.id);
        if data_of(thread) == thread.id {
            remove_data(engine, &thread.id);
        }
    }

    /// Stop the files served on a port. False when none are.
    pub fn stop_files(&self, port: u16) -> bool {
        let mut all = self.all();
        let id = all
            .iter()
            .find(|(_, r)| r.port == port && matches!(r.kind, Kind::Files(_)))
            .map(|(id, _)| id.clone());
        id.is_some_and(|id| all.remove(&id).is_some())
    }

    pub fn stop_all(&self) {
        self.all().clear();
    }

    /// The folders whose files the engine serves itself: no program of their own is
    /// listening, so the list of what is running is told of them here.
    pub fn files(&self) -> Vec<RunningServer> {
        self.all()
            .values_mut()
            .filter(|r| matches!(r.kind, Kind::Files(_)))
            .filter_map(|r| {
                r.alive().then(|| RunningServer {
                    pid: 0,
                    port: r.port,
                    url: r.url.clone().unwrap_or_default(),
                    name: "files".to_owned(),
                    command: clip("A folder's files, served by this app", 300),
                    project_id: Some(r.project_id.clone()),
                })
            })
            .collect()
    }
}

/// Remove a copy's data. What the program had open is let go a moment after it has ended.
pub fn remove_data(engine: &Engine, whose: &str) {
    let folder = data_folder(engine, whose);
    if whose.is_empty() || !folder.is_dir() {
        return;
    }
    tokio::spawn(async move {
        for wait in [300, 1_000, 3_000, 10_000] {
            tokio::time::sleep(Duration::from_millis(wait)).await;
            if tokio::fs::remove_dir_all(&folder).await.is_ok() || !folder.exists() {
                return;
            }
        }
        tracing::warn!("a copy's data could not be removed: {}", folder.display());
    });
}

/// The start command a project's files make plain, unless the person said it is another kind
/// of app than they look like.
pub async fn found(folder: &Path, said: Option<AppKind>) -> Option<(String, AppKind)> {
    let guess = crate::kinds::guess(folder).await;
    let (run, kind) = (guess.run?, guess.kind?);
    (said.is_none() || said == Some(kind)).then_some((run, kind))
}

/// What the project's files suggest, in words.
async fn guessed(folder: &Path, kind: Option<AppKind>) -> String {
    let guess = crate::kinds::guess(folder).await;
    match (guess.run, kind.or(guess.kind)) {
        (Some(run), _) => format!(" From its files, this may be it: `{run}`"),
        (None, Some(kind)) => format!(" It is {}.", in_words(kind)),
        _ => String::new(),
    }
}

fn in_words(kind: AppKind) -> &'static str {
    match kind {
        AppKind::Web => "a website or web app",
        AppKind::Desktop => "a desktop app",
        AppKind::Phone => "a phone app",
        AppKind::Game => "a game",
        AppKind::Cli => "a program used from a terminal",
        AppKind::Library => "a library, with nothing to start",
    }
}

/// Why nothing was started, and what this agent does about it.
async fn no_command(folder: &Path, thread: &Thread, kind: Option<AppKind>) -> String {
    if kind == Some(AppKind::Library) {
        return "This project has nothing to start: it is a library. Try it with its tests.".into();
    }
    let guess = guessed(folder, kind).await;
    if thread.helper.is_none() && thread.side_of.is_none() {
        return format!(
            "This project has no start command yet. Work it out from its README and its code, then call how_to_run with it: the app is started with it, and when it runs the command is kept, so that this tool works for you, for every helper and for the person.{guess}"
        );
    }
    format!(
        "This project has no start command yet.{guess} Start the app yourself: always in the background, never as a command you wait for (a server does not end, and you would be stuck until you are stopped), on a port of your own and with a data folder of your own outside the project. Stop it when you are done, and give the exact command in your answer, so that the coordinator can keep it for everybody."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_port_is_written_into_the_command_and_read_from_what_an_app_prints() {
        assert_eq!(
            with_port("npm run dev -- --port {port}", 4010),
            "npm run dev -- --port 4010"
        );
        assert_eq!(with_port("npm start", 4010), "npm start");
        let said = plain("  \u{1b}[32m➜\u{1b}[39m  Local:   http://localhost:\u{1b}[1m5173\u{1b}[22m/\n  api at http://127.0.0.1:8080 and again localhost:5173");
        assert_eq!(ports_said(&said), [5173, 8080]);
        assert!(ports_said("listening").is_empty());
        assert_eq!(end_of("  "), "It printed nothing.");
        assert!(end_of(&"é".repeat(5000)).len() <= SAID_SHOWN + 40);
    }

    #[tokio::test]
    async fn a_folders_files_are_served_but_nothing_hidden_and_only_to_this_computer() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("index.html"), "<p>hello</p>").unwrap();
        std::fs::create_dir(dir.path().join(".git")).unwrap();
        std::fs::write(dir.path().join(".git/config"), "secret").unwrap();
        std::fs::write(dir.path().join(".env"), "secret").unwrap();
        let (port, task) = serve_files(dir.path().to_owned()).await.unwrap();
        let get = |path: &'static str, host: Option<&'static str>| async move {
            let mut ask = reqwest::Client::new().get(format!("http://127.0.0.1:{port}{path}"));
            if let Some(host) = host {
                ask = ask.header("host", host);
            }
            let answer = ask.send().await.unwrap();
            (answer.status().as_u16(), answer.text().await.unwrap())
        };
        assert_eq!(get("/", None).await, (200, "<p>hello</p>".to_owned()));
        assert_eq!(get("/.git/config", None).await.0, 404);
        assert_eq!(get("/.env", None).await.0, 404);
        assert_eq!(get("/%2Egit/config", None).await.0, 404);
        assert_eq!(get("/", Some("evil.test")).await.0, 421);
        task.abort();
    }

    #[tokio::test]
    async fn a_command_that_ends_or_never_answers_is_said_so() {
        let dir = tempfile::tempdir().unwrap();
        let ended = Program::start("echo broken && exit 3", dir.path())
            .await
            .unwrap()
            .stands(0, START_WAIT, false)
            .await
            .unwrap_err();
        assert!(
            ended.contains("did not stay running") && ended.contains("broken"),
            "{ended}"
        );
        let quiet = if cfg!(windows) {
            "ping -n 30 127.0.0.1 > NUL"
        } else {
            "sleep 30"
        };
        // It goes on starting when the wait is over, and is given up only much later.
        let mut slow = Program::start(quiet, dir.path()).await.unwrap();
        let wait = Duration::from_millis(600);
        assert_eq!(slow.stands(0, wait, false).await, Ok(Stands::Starting));
        // A program with a window of its own never answers: it has started when it stays.
        slow.began = Instant::now() - WINDOW_STAYS;
        assert_eq!(slow.stands(0, wait, true).await, Ok(Stands::Window));
        if let Some(long_ago) = Instant::now().checked_sub(GIVE_UP) {
            slow.began = long_ago;
            let silent = slow.stands(0, wait, false).await.unwrap_err();
            assert!(silent.contains("Nothing answered on port"), "{silent}");
        }
    }

    #[tokio::test]
    async fn quotes_in_a_command_reach_the_program_as_they_are() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("a b");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("said.txt"), "found it").unwrap();
        let show = if cfg!(windows) { "type" } else { "cat" };
        let line = with_data(&format!("{show} {{data}}/said.txt && exit 3"), &folder);
        let line = if cfg!(windows) {
            line.replace("/said", "\\said")
        } else {
            line
        };
        let said = Program::start(&line, dir.path())
            .await
            .unwrap()
            .stands(0, START_WAIT, false)
            .await
            .unwrap_err();
        assert!(said.contains("found it"), "{said}");
        let one = with_data("go run . -data \"{data}\"", Path::new("/x"));
        assert_eq!(one, "go run . -data /x");
    }
}
