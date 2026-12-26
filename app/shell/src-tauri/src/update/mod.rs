//! New versions of the app. They come from the person's own Promptly server, which hands out
//! the installer on its Install apps page (`/downloads/PromptlyProjects.json` and
//! `PromptlyProjects-Setup.exe`, put there by `app/scripts/release.ps1`). Those names are from
//! before the app was one with Promptly: apps out there look for them, so they stay.
//!
//! The server is asked now and then what it has. A newer version is downloaded quietly, checked
//! against the owner's signature (`signed`) and kept (`waiting`). It is put in place when the
//! app is next started, before anything is open, or at once when the person says so. Work that
//! is going on is never cut short for it.
//!
//! Only on Windows, and only for the installed app: a copy run from the source would replace
//! the installed one.

mod signed;
mod waiting;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use minisign_verify::PublicKey;
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::state::{lock, Shell};
use crate::{init_script, lifecycle};

/// The public half of the owner's signing key. Empty until there is one: a new version is then
/// told of, and installed by hand.
const KEY: &str = include_str!("../../update-key.pub");

/// After the app has opened, so that it does not compete with that.
const FIRST_LOOK: Duration = Duration::from_secs(20);
/// A small file on the person's own server, so a new version is known of within the hour.
const LOOK_AGAIN: Duration = Duration::from_secs(60 * 60);
const LOOK_AGAIN_FAILED: Duration = Duration::from_secs(15 * 60);
const MAX_INFO: usize = 64 * 1024;
const MAX_INSTALLER: usize = 200 * 1024 * 1024;

/// Where updating stands.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "stage", rename_all = "snake_case")]
pub enum Stage {
    /// Not on this system, or not the installed app.
    #[default]
    Off,
    /// No Promptly server is connected, so there is nowhere to look.
    NoServer,
    /// Not looked yet.
    Idle,
    Looking,
    /// The newest there is.
    Current,
    /// The server does not hand out the app.
    Absent,
    /// The server did not answer as it should.
    Unreachable,
    /// There is a newer one, to be installed by hand: it, or this copy, has no signature.
    ByHand {
        version: String,
    },
    Getting {
        version: String,
    },
    /// Downloaded and checked.
    Ready {
        version: String,
    },
    /// What the server handed out is not the owner's.
    Refused {
        version: String,
    },
}

/// What the app's page is told (`update.state()` and the `pp-shell:update` event).
#[derive(Debug, Clone, Serialize)]
pub struct State {
    #[serde(flatten)]
    stage: Stage,
    auto: bool,
}

pub struct Update {
    stage: Mutex<Stage>,
    settings: Mutex<waiting::Settings>,
    /// One look at a time.
    looking: tokio::sync::Mutex<()>,
    /// A server was connected, or the setting turned on: look now.
    look: tokio::sync::Notify,
}

impl Update {
    pub fn new(shell_dir: &Path) -> Self {
        Self {
            stage: Mutex::new(if possible() { Stage::Idle } else { Stage::Off }),
            settings: Mutex::new(waiting::settings(shell_dir)),
            looking: Default::default(),
            look: Default::default(),
        }
    }
}

/// The key to check with. A debug build takes one from `PP_UPDATE_KEY`, for the end-to-end
/// check (`e2e/update.mjs`); the app that people get never does.
fn key() -> Option<PublicKey> {
    match test_key() {
        Some(text) => signed::key(&text),
        None => signed::key(KEY),
    }
}

fn test_key() -> Option<String> {
    if cfg!(debug_assertions) {
        std::env::var("PP_UPDATE_KEY").ok()
    } else {
        None
    }
}

/// Is this the installed app, on a system it can be updated on? The installer puts its
/// uninstaller beside the program.
fn possible() -> bool {
    let installed = || {
        std::env::current_exe()
            .ok()
            .is_some_and(|exe| exe.with_file_name("uninstall.exe").is_file())
    };
    cfg!(windows) && (test_key().is_some() || installed())
}

fn current() -> Version {
    Version::parse(env!("CARGO_PKG_VERSION")).unwrap_or(Version::new(0, 0, 0))
}

// ---- telling ------------------------------------------------------------------------------------

pub fn state(app: &AppHandle) -> State {
    let shell = app.state::<Shell>();
    let stage = lock(&shell.update.stage).clone();
    let auto = lock(&shell.update.settings).auto;
    State { stage, auto }
}

fn tell(app: &AppHandle) {
    if let Ok(json) = serde_json::to_string(&state(app)) {
        for page in crate::apart::pages(app) {
            let _ = page.eval(init_script::update(&json));
        }
    }
}

fn set(app: &AppHandle, stage: Stage) {
    let changed = {
        let shell = app.state::<Shell>();
        let mut held = lock(&shell.update.stage);
        std::mem::replace(&mut *held, stage.clone()) != stage
    };
    if changed {
        tracing::info!(?stage, "update");
        tell(app);
    }
}

// ---- looking ------------------------------------------------------------------------------------

/// What the server says of the installer it has. The rest of the file is for the install page.
#[derive(Deserialize)]
struct Offer {
    version: Version,
    #[serde(default)]
    signature: Option<String>,
}

enum Miss {
    /// The server has no such file.
    Absent,
    Failed(String),
}

/// Looks now and then, for as long as the app runs.
pub async fn follow(app: &AppHandle) {
    if !possible() {
        return;
    }
    let shell = app.state::<Shell>();
    tokio::time::sleep(FIRST_LOOK.min(first_look())).await;
    loop {
        if lock(&shell.update.settings).auto {
            look(app).await;
        }
        let failed = matches!(
            *lock(&shell.update.stage),
            Stage::Unreachable | Stage::Refused { .. }
        );
        let wait = if failed {
            LOOK_AGAIN_FAILED
        } else {
            LOOK_AGAIN
        };
        tokio::select! {
            _ = tokio::time::sleep(wait) => {}
            _ = shell.update.look.notified() => {}
        }
    }
}

/// The end-to-end check does not wait.
fn first_look() -> Duration {
    if test_key().is_some() {
        Duration::ZERO
    } else {
        FIRST_LOOK
    }
}

/// The server was chosen or left.
pub fn server_changed(app: &AppHandle) {
    app.state::<Shell>().update.look.notify_one();
}

/// Asks the server, and gets the newer version when it has one.
pub async fn look(app: &AppHandle) {
    let shell = app.state::<Shell>();
    if !possible() {
        return;
    }
    let Ok(_one) = shell.update.looking.try_lock() else {
        return;
    };
    let key = key();
    let held = {
        let (dir, key) = (shell.shell_dir.clone(), key.clone());
        blocking(move || Some(waiting::find(&dir, &key?, &current())?.1)).await
    };
    let server = lock(&shell.promptly.settings).server.clone();
    let stage = match server {
        None => Stage::NoServer,
        Some(server) => {
            if held.is_none() {
                set(app, Stage::Looking);
            }
            get(app, &server, key, held.as_ref()).await
        }
    };
    // One that is here already stays good, whatever became of the server.
    let stage = match (stage, held) {
        (new @ (Stage::Ready { .. } | Stage::ByHand { .. }), _) => new,
        (_, Some(version)) => ready(&version),
        (stage, None) => stage,
    };
    set(app, stage);
}

fn ready(version: &Version) -> Stage {
    Stage::Ready {
        version: version.to_string(),
    }
}

async fn get(
    app: &AppHandle,
    server: &str,
    key: Option<PublicKey>,
    held: Option<&Version>,
) -> Stage {
    let url = format!("{server}/downloads/PromptlyProjects.json");
    let offer = match fetch(&url, MAX_INFO).await {
        Ok(body) => serde_json::from_slice::<Offer>(&body),
        Err(Miss::Absent) => return Stage::Absent,
        Err(Miss::Failed(why)) => {
            tracing::warn!("could not ask the server for a new version: {why}");
            return Stage::Unreachable;
        }
    };
    // A server from before it had the app answers with a page of its own.
    let Ok(offer) = offer else {
        return Stage::Absent;
    };
    if offer.version <= current() {
        return Stage::Current;
    }
    if held.is_some_and(|h| *h >= offer.version) {
        return Stage::Current;
    }
    let version = offer.version.to_string();
    let (Some(key), Some(signature)) = (key, offer.signature) else {
        return Stage::ByHand { version };
    };
    set(
        app,
        Stage::Getting {
            version: version.clone(),
        },
    );
    // The version in the address only keeps a cache on the way from answering with the last one.
    let url = format!("{server}/downloads/PromptlyProjects-Setup.exe?v={version}");
    let installer = match fetch(&url, MAX_INSTALLER).await {
        Ok(bytes) => bytes,
        Err(_) => {
            tracing::warn!("could not download the new version");
            return Stage::Unreachable;
        }
    };
    let dir = app.state::<Shell>().shell_dir.clone();
    let asked = version.clone();
    let kept = blocking(move || {
        if signed::version(&key, &installer, &signature)?.to_string() != asked {
            return None;
        }
        Some(waiting::keep(&dir, &installer, &signature))
    })
    .await;
    match kept {
        Some(Ok(())) => Stage::Ready { version },
        Some(Err(e)) => {
            tracing::warn!("could not keep the new version: {e}");
            Stage::Unreachable
        }
        None => {
            tracing::error!(%version, "the server's installer is not signed by the app's maker");
            Stage::Refused { version }
        }
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Option<T> + Send + 'static) -> Option<T> {
    tauri::async_runtime::spawn_blocking(f).await.ok().flatten()
}

async fn fetch(url: &str, most: usize) -> Result<Vec<u8>, Miss> {
    let failed = |e: reqwest::Error| Miss::Failed(e.without_url().to_string());
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(30 * 60))
        .user_agent(concat!("PromptlyDesktop/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(failed)?;
    let mut answer = http.get(url).send().await.map_err(failed)?;
    match answer.status().as_u16() {
        200 => {}
        404 => return Err(Miss::Absent),
        other => return Err(Miss::Failed(format!("it answered {other}"))),
    }
    let mut body = Vec::new();
    while let Some(chunk) = answer.chunk().await.map_err(failed)? {
        body.extend_from_slice(&chunk);
        if body.len() > most {
            return Err(Miss::Failed("the answer is too large".into()));
        }
    }
    Ok(body)
}

pub fn set_auto(app: &AppHandle, on: bool) {
    let shell = app.state::<Shell>();
    remember(&shell, |s| s.auto = on);
    if on {
        shell.update.look.notify_one();
    }
    tell(app);
}

fn remember(shell: &Shell, change: impl FnOnce(&mut waiting::Settings)) {
    let mut settings = lock(&shell.update.settings);
    change(&mut settings);
    if let Err(e) = waiting::save(&shell.shell_dir, &settings) {
        tracing::warn!("could not save the update settings: {e}");
    }
}

// ---- installing ---------------------------------------------------------------------------------

/// The person said yes: quits as always, then installs, and the installer opens the app again.
/// One that has to be installed by hand opens the server's install page in the browser.
pub fn install(app: &AppHandle) -> Result<(), String> {
    let shell = app.state::<Shell>();
    if matches!(*lock(&shell.update.stage), Stage::ByHand { .. }) {
        let page = lock(&shell.promptly.settings)
            .server
            .as_ref()
            .and_then(|s| format!("{s}/apps/install").parse().ok())
            .ok_or("There is no Promptly server to get it from.")?;
        return shell.open_outside(&page);
    }
    let found = key().and_then(|k| waiting::find(&shell.shell_dir, &k, &current()));
    let Some((file, version)) = found else {
        set(app, Stage::Idle);
        shell.update.look.notify_one();
        return Err("The new version is not here any more. It is being fetched again.".into());
    };
    remember(&shell, |s| s.tried = Some(version.to_string()));
    lifecycle::quit_and(app, Some(file));
    Ok(())
}

/// At the start, before anything is open: puts a version that waits in place. True: the
/// installer runs and will open the app again, so this copy ends.
pub fn install_waiting(shell_dir: &Path) -> bool {
    if !possible() {
        return false;
    }
    let Some(key) = key() else {
        return false;
    };
    let Some((file, version)) = waiting::find(shell_dir, &key, &current()) else {
        return false;
    };
    let mut settings = waiting::settings(shell_dir);
    if !may_start(&settings, &version) {
        return false;
    }
    settings.tried = Some(version.to_string());
    // Unless this is written down, a version that will not install would keep the app shut.
    if let Err(e) = waiting::save(shell_dir, &settings) {
        tracing::warn!("the new version waits: {e}");
        return false;
    }
    tracing::info!(%version, "installing the new version before opening");
    run(&file)
}

fn may_start(settings: &waiting::Settings, version: &Version) -> bool {
    settings.auto && settings.tried.as_deref() != Some(&version.to_string())
}

/// Starts the installer: a small window with its progress and no questions, then the app.
pub fn run(file: &PathBuf) -> bool {
    match std::process::Command::new(file)
        .args(["/P", "/R", "/UPDATE"])
        .spawn()
    {
        Ok(_) => true,
        Err(e) => {
            tracing::error!("the installer could not be started: {e}");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_that_did_not_install_is_not_started_by_itself_again() {
        let version = Version::new(9, 8, 7);
        let mut s = waiting::Settings::default();
        assert!(may_start(&s, &version));
        s.tried = Some("9.8.7".into());
        assert!(!may_start(&s, &version));
        assert!(may_start(&s, &Version::new(9, 8, 8)));
        s.auto = false;
        assert!(!may_start(&s, &Version::new(9, 8, 8)));
    }

    #[test]
    fn the_page_is_told_in_the_words_it_knows() {
        let state = State {
            stage: Stage::Ready {
                version: "9.8.7".into(),
            },
            auto: true,
        };
        assert_eq!(
            serde_json::to_value(state).unwrap(),
            serde_json::json!({ "stage": "ready", "version": "9.8.7", "auto": true })
        );
    }

    #[test]
    fn the_servers_file_is_read_with_and_without_a_signature() {
        let offer: Offer = serde_json::from_str(
            r#"{ "version": "0.2.0", "file": "x.exe", "size_bytes": 1, "sha256": "00" }"#,
        )
        .unwrap();
        assert_eq!(offer.version, Version::new(0, 2, 0));
        assert!(offer.signature.is_none());
        assert!(serde_json::from_str::<Offer>(r#"{ "version": "0.2.0/../x" }"#).is_err());
    }
}
