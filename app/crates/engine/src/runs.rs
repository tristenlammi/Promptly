//! The app being built, started by this app for an agent that asks (the `run` tool).
//!
//! The person says once, in the project's setup, how the app is run (`npm run dev -- --port
//! {port}`). An agent that wants to see its work then asks for the app to be started: it is
//! started from the agent's own folder (a helper's own copy of the project), on a port that
//! is free, so several copies run side by side without each agent finding a port and a
//! command of its own. A project with no command set, whose folder has an `index.html`, has
//! its files served as they are.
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
use pp_protocol::api::running::RunningServer;
use pp_protocol::api::threads::Thread;
use tokio::io::AsyncReadExt;

use crate::auth::host_allowed;
use crate::core::Engine;
use crate::util::clip;

/// How long a started app has to answer on its port.
const START_WAIT: Duration = Duration::from_secs(60);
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
    Program(pp_proc::Tree),
    /// The folder's files, served by the engine itself.
    Files(tokio::task::JoinHandle<()>),
}

struct Run {
    project_id: String,
    port: u16,
    url: String,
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
            Kind::Program(tree) => matches!(tree.child.try_wait(), Ok(None)),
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

/// Start the person's command in `folder` and wait until the app answers.
async fn start_program(
    command: &str,
    folder: &Path,
    engine_port: u16,
    wait: Duration,
) -> Result<(u16, String, Arc<Mutex<String>>, pp_proc::Tree), String> {
    let port = free_port().await?;
    let line = with_port(command, port);
    let mut cmd = if cfg!(windows) {
        let mut c = tokio::process::Command::new("cmd");
        c.arg("/C").arg(&line);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.arg("-c").arg(&line);
        c
    };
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
    let printed = |said: &Arc<Mutex<String>>| {
        let said = said.lock().unwrap_or_else(PoisonError::into_inner);
        plain(&said)
    };

    let began = Instant::now();
    loop {
        if answers(port).await {
            return Ok((port, line, said, tree));
        }
        // An app that takes no port from its command or from PORT says where it is.
        if began.elapsed() >= OWN_PORT_FIRST {
            for other in ports_said(&printed(&said)) {
                if other != port && other != engine_port && answers(other).await {
                    return Ok((other, line, said, tree));
                }
            }
        }
        if let Ok(Some(status)) = tree.child.try_wait() {
            // What it wrote last may still be on its way.
            tokio::time::sleep(Duration::from_millis(200)).await;
            return Err(format!(
                "The app did not stay running: `{line}` ended with {status}. {}",
                end_of(&printed(&said))
            ));
        }
        if began.elapsed() >= wait {
            tree.kill();
            return Err(format!(
                "Nothing answered on port {port} after {}, so it was stopped. The command is `{line}`. It must start the app on the port it is given: {{port}} in the command is replaced with it, and the PORT environment variable holds it. {}",
                crate::util::spoken_duration(wait),
                end_of(&printed(&said))
            ));
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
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
        let ends = if thread.helper.is_some() {
            "It is stopped when you call the stop tool, and when your turn ends."
        } else {
            "It keeps running until you call the stop tool."
        };
        {
            let mut all = self.all();
            let running = all.get_mut(&thread.id).is_some_and(|r| r.alive());
            if running && !restart {
                let run = &all[&thread.id];
                return Ok(format!(
                    "The app is running already at {} ({}). {ends} Call run with restart: true to start it afresh.\n\n{}",
                    run.url,
                    run.how,
                    end_of(&run.said())
                ));
            }
            // What ran before ends here, with everything it started.
            all.remove(&thread.id);
        }
        let command = engine
            .project(&thread.project_id)
            .await
            .ok()
            .and_then(|p| p.setup.run_command)
            .map(|c| c.trim().to_owned())
            .filter(|c| !c.is_empty());
        let folder = PathBuf::from(&thread.workspace.path);
        let (port, how, said, kind) = match command {
            Some(command) => {
                let (port, line, said, tree) =
                    start_program(&command, &folder, engine.port(), START_WAIT).await?;
                (
                    port,
                    format!("started with `{line}` in your folder"),
                    said,
                    Kind::Program(tree),
                )
            }
            None if folder.join("index.html").is_file() => {
                let (port, task) = serve_files(folder).await?;
                (
                    port,
                    "the files of your folder, served as they are".to_owned(),
                    Arc::new(Mutex::new(String::new())),
                    Kind::Files(task),
                )
            }
            None => {
                return Err(
                    "This project has no way to run set, and its folder has no index.html to serve. Start the app yourself, on a port of your own if you work in a copy of the project, and tell the person that the project's setup has a field for how the app is run (\"How to run this app\"), which makes this tool work.".to_owned(),
                )
            }
        };
        let url = format!("http://localhost:{port}");
        let answer = format!(
            "The app is running at {url} ({how}). Give that address to the look tool. {ends}{}",
            match &kind {
                Kind::Program(_) => {
                    let said = said.lock().unwrap_or_else(PoisonError::into_inner);
                    format!("\n\n{}", end_of(&plain(&said)))
                }
                Kind::Files(_) => String::new(),
            }
        );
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
        all.insert(
            thread.id.clone(),
            Run {
                project_id: thread.project_id.clone(),
                port,
                url,
                how,
                said,
                started: Instant::now(),
                kind,
            },
        );
        Ok(answer)
    }

    /// Where the app a thread started answers, while it is running.
    pub fn url_of(&self, thread_id: &str) -> Option<String> {
        let mut all = self.all();
        let run = all.get_mut(thread_id)?;
        run.alive().then(|| run.url.clone())
    }

    /// Stop what a thread's agent started. False when it had nothing running.
    pub fn stop(&self, thread_id: &str) -> bool {
        self.all().remove(thread_id).is_some()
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
                    url: r.url.clone(),
                    name: "files".to_owned(),
                    command: clip("A folder's files, served by this app", 300),
                    project_id: Some(r.project_id.clone()),
                })
            })
            .collect()
    }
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
        let ended = start_program("echo broken && exit 3", dir.path(), 0, START_WAIT)
            .await
            .err()
            .unwrap();
        assert!(
            ended.contains("did not stay running") && ended.contains("broken"),
            "{ended}"
        );
        let quiet = if cfg!(windows) {
            "ping -n 30 127.0.0.1 > NUL"
        } else {
            "sleep 30"
        };
        let silent = start_program(quiet, dir.path(), 0, Duration::from_millis(600))
            .await
            .err()
            .unwrap();
        assert!(silent.contains("Nothing answered on port"), "{silent}");
    }
}
