//! The person, somewhere else: the same engine, reached through their own Promptly server
//! (`pp-feed` carries it) by a device they allowed at this computer.
//!
//! From away they carry on their projects: talk to agents, answer what waits, look at the
//! work, save points and commits. What decides *what may run on this computer without a
//! question* (commands, connectors, permission rules, projects and their folders) and what
//! only makes sense at its screen (terminals, the preview) stays here. The list names what
//! passes: a method somebody adds later does not, until it is put on it.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use pp_protocol::api::projects::NotifyLevel;
use pp_protocol::api::threads::{Thread, ThreadStatus, ThreadTurnEvent};
use pp_protocol::timeline::TurnStatus;
use pp_protocol::ApiError;
use serde_json::Value;
use tokio::sync::{broadcast, mpsc, watch};

use crate::core::Engine;
use crate::server::{converse, Reach, Shared};

/// What passes whole.
const PASSES: &[&str] = &[
    "app.info",
    "settings.get",
    "providers.list",
    "providers.refresh",
    "providers.usage",
    "projects.list",
    "projects.main",
    "projects.plans",
    "projects.usage",
    "threads.list",
    "threads.create",
    "threads.get",
    "threads.update",
    "threads.delete",
    "threads.commands",
    "threads.side",
    "threads.fork",
    "threads.rewind",
    "turns.start",
    "turns.interrupt",
    "turns.approve",
    "turns.answer",
    "turns.attach",
    "turns.read_attachment",
    "turns.cancel_queued",
    "turns.send_queued",
    "turns.queue_first",
    "checkpoints.list",
    "checkpoints.diff",
    "checkpoints.restore",
    "checkpoints.commits_since",
    "git.status",
    "git.diff",
    "git.branches",
    "git.checkout",
    "git.stage",
    "git.unstage",
    "git.discard",
    "git.commit",
    "git.push",
    "git.pull",
    "git.fetch",
    "git.pull_request",
    "git.create_pull_request",
    "files.list",
    "files.read",
    "files.search",
    "files.grep",
    "files.watch",
    "files.unwatch",
    "agents.list",
    "mcp.list",
    "team.variant_answer",
    "team.variant_picture",
    "team.plan_answer",
    "team.grants",
    "team.revoke",
    "team.hand",
    "memory.list",
    "memory.read",
    "map.status",
    "map.refresh",
    "map.forget_decision",
    "brief.get",
    "brief.remember",
    "brief.forget",
    "issues.list",
    "issues.refresh",
    "issues.fix",
    "issues.dismiss",
    "issues.merge",
    "projects.icon",
    "jobs.list",
    "jobs.run",
    "jobs.dismiss",
    "jobs.merge",
    "running.list",
    "running.stop",
];

/// What never leaves the computer: what a terminal shows, and what a window there is to do.
const EVENTS_HERE: &[&str] = &[
    "terminal.output",
    "terminal.exited",
    "preview.command",
    "browser.asked",
    "plugins.changed",
    "plugins.asked",
];

/// Whether a request from away may be answered.
pub fn check(method: &str, params: &Value) -> Result<(), ApiError> {
    let no = |why: &str| Err(ApiError::new("here_only", why));
    // An agent that never asks may do anything on this computer, and would answer what waits
    // for the person by itself. A thread that has it already keeps it.
    if params.get("access").and_then(Value::as_str) == Some("full_access") {
        return no("Full access can only be turned on at the computer itself.");
    }
    if PASSES.contains(&method) || (method == "settings.update" && only_looks(params)) {
        return Ok(());
    }
    no("That can only be done at the computer itself.")
}

/// How the lists look (pins, tabs, what is folded) and how one writes, and nothing else of
/// the settings: some of what the UI keeps there decides what it warns of or opens here.
fn only_looks(params: &Value) -> bool {
    let only = |v: Option<&Value>, may: &dyn Fn(&str, &Value) -> bool| {
        v.and_then(Value::as_object)
            .is_some_and(|o| o.iter().all(|(k, v)| may(k, v)))
    };
    only(params.get("patch"), &|k, ui| {
        k == "ui"
            && only(Some(ui), &|k, part| match k {
                "sidebar" | "projects" | "palette" | "changes" => true,
                "composer" => only(Some(part), &|k, _| matches!(k, "enterSends" | "steerFirst")),
                _ => false,
            })
    })
}

/// Takes out of an answer what is for this computer only: a connector's command line or
/// address can hold a key.
pub(crate) fn without_secrets(method: &str, answer: &mut Value) {
    if method != "mcp.list" {
        return;
    }
    for server in answer["servers"].as_array_mut().into_iter().flatten() {
        server["target"] = "".into();
    }
}

pub fn event_passes(event: &str) -> bool {
    !EVENTS_HERE.contains(&event)
}

/// How long a thread has to stay as it is before it is news: helpers' answers start the next
/// turn a moment after one ends, and some questions are answered by the app itself.
const SETTLES: Duration = Duration::from_secs(4);

/// Something to tell the person where they are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct News {
    pub kind: NewsKind,
    /// The thread to open: for a helper's or a side chat's news, the one it belongs to.
    pub thread_id: String,
    pub title: String,
    pub project: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NewsKind {
    NeedsYou,
    /// What it waited for was answered: the news of that can go. Has no title or project.
    Answered,
    Finished,
    Failed,
}

/// Cheap to clone. Works until the engine stops.
#[derive(Clone)]
pub struct Away {
    engine: Arc<Engine>,
    shared: Shared,
    stop: watch::Receiver<bool>,
}

impl Away {
    pub(crate) fn new(engine: Arc<Engine>, shared: Shared, stop: watch::Receiver<bool>) -> Self {
        Self {
            engine,
            shared,
            stop,
        }
    }

    /// A connection like the window's own, for a person who is away: requests in, answers and
    /// events out. It ends when either end is dropped, when what goes out is not taken fast
    /// enough, or when the engine stops.
    pub fn connect(&self) -> (mpsc::Sender<String>, mpsc::Receiver<String>) {
        let (inn, mut asked) = mpsc::channel::<String>(256);
        let (out, said) = mpsc::channel::<String>(1024);
        let away = self.clone();
        tokio::spawn(async move {
            let mut texts = std::pin::pin!(futures::stream::poll_fn(|cx| asked.poll_recv(cx)));
            let talk = converse(&away.shared, away.stop, &mut texts, Reach::Away, |text| {
                out.send(text)
            });
            tokio::select! {
                _ = talk => {}
                () = out.closed() => {}
            }
        });
        (inn, said)
    }

    /// What happens that the person may want to know of, as each project's notification level
    /// has it. Whether they are at the computer, and so know already, is the caller's to say.
    pub fn news(&self) -> mpsc::Receiver<News> {
        let (tell, news) = mpsc::channel(64);
        let engine = self.engine.clone();
        let mut events = self.shared.events.subscribe();
        let mut stop = self.stop.clone();
        tokio::spawn(async move {
            let waiting: Arc<Mutex<HashSet<String>>> = Arc::default();
            // Threads whose waiting was told of, and which thread was named for each.
            let told: Arc<Mutex<HashMap<String, String>>> = Arc::default();
            // Each thread's latest turn that ended: an older one's end is no news any more.
            let ended: Arc<Mutex<HashMap<String, String>>> = Arc::default();
            loop {
                let frame = tokio::select! {
                    f = events.recv() => match f {
                        Ok(f) => f,
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => return,
                    },
                    _ = stop.wait_for(|s| *s) => return,
                    () = tell.closed() => return,
                };
                let (engine, tell) = (engine.clone(), tell.clone());
                match frame.event.as_str() {
                    "thread.updated" => {
                        let Ok(thread) = serde_json::from_value::<Thread>(frame.data) else {
                            continue;
                        };
                        let mut set = lock(&waiting);
                        if thread.status != ThreadStatus::NeedsYou && thread.waits_for.is_none() {
                            set.remove(&thread.id);
                            drop(set);
                            if let Some(thread_id) = lock(&told).remove(&thread.id) {
                                let _ = tell.try_send(News {
                                    kind: NewsKind::Answered,
                                    thread_id,
                                    title: String::new(),
                                    project: String::new(),
                                });
                            }
                        } else if set.insert(thread.id.clone()) {
                            let (waiting, told) = (waiting.clone(), told.clone());
                            tokio::spawn(async move {
                                tokio::time::sleep(SETTLES).await;
                                // Answered meanwhile, or waiting again for something else.
                                if !lock(&waiting).contains(&thread.id) {
                                    return;
                                }
                                let kind = NewsKind::NeedsYou;
                                if let Some(shown) = send(&engine, &tell, &thread.id, kind).await {
                                    lock(&told).insert(thread.id, shown);
                                }
                            });
                        }
                    }
                    "thread.turn" => {
                        let Ok(e) = serde_json::from_value::<ThreadTurnEvent>(frame.data) else {
                            continue;
                        };
                        let kind = match e.turn.status {
                            TurnStatus::Completed => NewsKind::Finished,
                            TurnStatus::Failed => NewsKind::Failed,
                            // The person did that; or it has only begun.
                            TurnStatus::Interrupted | TurnStatus::Running => {
                                lock(&ended).remove(&e.thread_id);
                                continue;
                            }
                        };
                        lock(&ended).insert(e.thread_id.clone(), e.turn.id.clone());
                        let ended = ended.clone();
                        tokio::spawn(async move {
                            tokio::time::sleep(SETTLES).await;
                            {
                                let mut last = lock(&ended);
                                if last.get(&e.thread_id) != Some(&e.turn.id) {
                                    return;
                                }
                                last.remove(&e.thread_id);
                            }
                            send(&engine, &tell, &e.thread_id, kind).await;
                        });
                    }
                    _ => {}
                }
            }
        });
        news
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Tells it, if it still is news and the person wants news of this kind. Returns the thread it named.
async fn send(
    engine: &Engine,
    tell: &mpsc::Sender<News>,
    thread_id: &str,
    kind: NewsKind,
) -> Option<String> {
    match news_of(engine, thread_id, kind).await {
        Ok(Some(news)) => {
            let shown = news.thread_id.clone();
            tell.try_send(news).ok().map(|()| shown)
        }
        Ok(None) => None,
        Err(e) => {
            tracing::warn!("news of a thread could not be told: {e}");
            None
        }
    }
}

async fn news_of(
    engine: &Engine,
    thread_id: &str,
    kind: NewsKind,
) -> Result<Option<News>, pp_store::StoreError> {
    if !engine.store.settings().await?.notifications {
        return Ok(None);
    }
    let Some(thread) = engine.store.thread(thread_id).await? else {
        return Ok(None);
    };
    let parent = thread
        .side_of
        .clone()
        .or_else(|| thread.helper.as_ref().map(|h| h.of.clone()));
    if kind != NewsKind::NeedsYou {
        // A helper's end is its coordinator's business, and a coordinator whose helpers are
        // still at work has not finished.
        // One that ended with something open for the person was told of as that.
        if parent.is_some()
            || matches!(thread.status, ThreadStatus::Running)
            || (kind == NewsKind::Finished && thread.waits_for.is_some())
        {
            return Ok(None);
        }
        let helpers = engine.store.helper_threads(thread_id).await?;
        let busy = |t: &Thread| matches!(t.status, ThreadStatus::Running | ThreadStatus::NeedsYou);
        if kind == NewsKind::Finished && helpers.iter().any(busy) {
            return Ok(None);
        }
    }
    let Some(project) = engine.store.project(&thread.project_id).await? else {
        return Ok(None);
    };
    match project.setup.notify {
        NotifyLevel::Off => return Ok(None),
        NotifyLevel::NeedsYou if kind == NewsKind::Finished => return Ok(None),
        _ => {}
    }
    let shown = match &parent {
        Some(id) => engine.store.thread(id).await?.unwrap_or(thread),
        None => thread,
    };
    Ok(Some(News {
        kind,
        thread_id: shown.id,
        title: shown.title,
        project: project.name,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Everything the protocol has either passes or is on this list on purpose.
    const HERE: &[&str] = &[
        "agents.remove",
        "agents.save",
        "brief.clip",
        "brief.set_connectors",
        "brief.set_playbooks",
        "brief.set_shelf",
        "brief.set_skill",
        "files.open",
        "files.write",
        "git.init",
        "issues.reporter",
        // What an agent does with nobody there is set up at the computer itself.
        "jobs.remove",
        "jobs.limit",
        "jobs.save",
        // The browser and its tabs are this computer's.
        "browser.chat",
        "browser.placed",
        "mcp.add",
        "mcp.remove",
        "memory.write",
        // What agents can reach, and what it is signed in with, is this computer's.
        "plugins.add",
        "plugins.connect",
        "plugins.list",
        "plugins.remove",
        "plugins.sign_in",
        "plugins.update",
        "preview.answer",
        "preview.open",
        // Programs are installed and updated at the computer.
        "providers.update",
        "projects.add",
        "projects.remove",
        "projects.update",
        "running.start",
        "settings.update",
        "terminal.attach",
        "terminal.close",
        "terminal.list",
        "terminal.open",
        "terminal.resize",
        "terminal.write",
    ];

    #[test]
    fn every_method_was_thought_about() {
        for m in pp_protocol::all_methods() {
            let passes = check(m.name, &json!({})).is_ok() && m.name != "settings.update";
            assert_ne!(
                passes,
                HERE.contains(&m.name),
                "{}: say in away.rs whether it may be done from away",
                m.name
            );
        }
        assert_eq!(check("made.up", &json!({})).unwrap_err().code, "here_only");
    }

    #[test]
    fn of_the_settings_only_the_looks_change_from_away() {
        let update = |patch: Value| check("settings.update", &json!({ "patch": patch }));
        assert!(update(
            json!({ "ui": { "sidebar": { "tab": "a" }, "composer": { "enterSends": false } } })
        )
        .is_ok());
        for no in [
            json!({ "ui": {}, "hooks": [] }),
            json!({ "notifications": false }),
            json!({ "ui": { "composer": { "fullAccessConfirmed": true } } }),
            json!({ "ui": { "preview": { "recent": ["x"] } } }),
            json!({ "ui": null }),
            json!(["ui"]),
            Value::Null,
        ] {
            assert!(update(no.clone()).is_err(), "{no}");
        }
        assert!(check("settings.update", &json!({ "ui": {} })).is_err());
    }

    #[test]
    fn nobody_is_told_never_to_ask_from_away() {
        for method in ["threads.create", "threads.update"] {
            assert!(check(method, &json!({ "access": "full_access" })).is_err());
            assert!(check(method, &json!({ "access": "supervised" })).is_ok());
        }
    }

    #[test]
    fn a_connectors_command_line_stays_here() {
        let mut answer = json!({ "servers": [{ "name": "a", "target": "npx a --key s3cret" }] });
        without_secrets("mcp.list", &mut answer);
        assert_eq!(
            answer,
            json!({ "servers": [{ "name": "a", "target": "" }] })
        );
    }
}
