//! The registry against scripted providers. Time is paused, so delays cost nothing and are
//! exact.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pp_protocol::api::providers::{AuthState, AuthStatus, ModelInfo, ProviderInfo};
use pp_provider::{not_installed, AgentSession, EventSink, Provider, ProviderError, SessionConfig};
use pp_rpc::{Ctx, FixedWorkspaces, Router};
use serde_json::{json, Value};
use tokio::time::Instant;

use crate::Registry;

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Answer,
    Hang,
    Panic,
}

struct Scripted {
    id: String,
    delay: Duration,
    mode: Mutex<Mode>,
    info: Mutex<ProviderInfo>,
    calls: AtomicUsize,
}

impl Scripted {
    fn new(id: &str, delay_ms: u64, installed: bool, status: AuthStatus) -> Arc<Self> {
        let mut info = not_installed(id, id);
        info.installed = installed;
        info.auth = AuthState {
            status,
            account: None,
            plan: None,
            method: None,
        };
        Arc::new(Self {
            id: id.to_owned(),
            delay: Duration::from_millis(delay_ms),
            mode: Mutex::new(Mode::Answer),
            info: Mutex::new(info),
            calls: AtomicUsize::new(0),
        })
    }

    fn set_mode(&self, mode: Mode) {
        *self.mode.lock().unwrap() = mode;
    }

    fn edit(&self, f: impl FnOnce(&mut ProviderInfo)) {
        f(&mut self.info.lock().unwrap());
    }

    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

#[async_trait::async_trait]
impl Provider for Scripted {
    fn id(&self) -> &str {
        &self.id
    }

    async fn probe(&self) -> ProviderInfo {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let mode = *self.mode.lock().unwrap();
        match mode {
            Mode::Hang => std::future::pending::<()>().await,
            Mode::Panic => panic!("scripted probe panic"),
            Mode::Answer => {}
        }
        tokio::time::sleep(self.delay).await;
        self.info.lock().unwrap().clone()
    }

    async fn start_session(
        &self,
        _config: SessionConfig,
        _events: EventSink,
    ) -> Result<Box<dyn AgentSession>, ProviderError> {
        Err(ProviderError::Failed("scripted".into()))
    }
}

fn registry(providers: &[&Arc<Scripted>]) -> Registry {
    Registry::new(
        providers
            .iter()
            .map(|p| (*p).clone() as Arc<dyn Provider>)
            .collect(),
    )
}

fn serve(registry: Registry) -> (Router, Ctx) {
    let (workspaces, _) = FixedWorkspaces::project(std::env::temp_dir());
    let ctx = Ctx {
        events: pp_rpc::Events::new(),
        workspaces,
        data_dir: std::env::temp_dir(),
    };
    let mut router = Router::new();
    crate::register(&mut router, &ctx, registry);
    (router, ctx)
}

async fn call(router: &Router, method: &str) -> Vec<Value> {
    let result = router.dispatch(method, json!({})).await.unwrap();
    result["providers"].as_array().unwrap().clone()
}

fn ids(list: &[Value]) -> Vec<&str> {
    list.iter().map(|p| p["id"].as_str().unwrap()).collect()
}

fn ids_of(list: &[ProviderInfo]) -> Vec<&str> {
    list.iter().map(|p| p.id.as_str()).collect()
}

#[tokio::test(start_paused = true)]
async fn list_answers_from_the_cache() {
    let a = Scripted::new("a", 10, true, AuthStatus::SignedIn);
    let (router, _ctx) = serve(registry(&[&a]));
    call(&router, "providers.list").await;
    a.edit(|i| i.version = Some("2".into()));
    let again = call(&router, "providers.list").await;
    assert_eq!(a.calls(), 1);
    assert!(again[0]["version"].is_null());
    // refresh looks again and sees the change
    let fresh = call(&router, "providers.refresh").await;
    assert_eq!(fresh[0]["version"], "2");
    assert_eq!(a.calls(), 2);
}

#[tokio::test(start_paused = true)]
async fn the_first_call_waits_for_the_first_look() {
    let a = Scripted::new("a", 3000, true, AuthStatus::SignedIn);
    let (router, _ctx) = serve(registry(&[&a]));
    let start = Instant::now();
    let list = call(&router, "providers.list").await;
    assert_eq!(start.elapsed(), Duration::from_secs(3));
    assert_eq!(list.len(), 1);
    // the look began at register, so the call joined it rather than starting another
    assert_eq!(a.calls(), 1);
}

#[tokio::test(start_paused = true)]
async fn providers_are_probed_at_the_same_time() {
    let all: Vec<_> = (0..6)
        .map(|i| Scripted::new(&format!("p{i}"), 2000, true, AuthStatus::SignedIn))
        .collect();
    let reg = registry(&all.iter().collect::<Vec<_>>());
    let start = Instant::now();
    let list = reg.probe_all().await;
    assert_eq!(start.elapsed(), Duration::from_secs(2));
    assert_eq!(list.len(), 6);
}

#[tokio::test(start_paused = true)]
async fn a_hanging_probe_is_cut_off_and_marked() {
    let fast = Scripted::new("fast", 10, true, AuthStatus::SignedIn);
    let hung = Scripted::new("hung", 0, true, AuthStatus::SignedIn);
    hung.set_mode(Mode::Hang);
    let reg = registry(&[&hung, &fast]);
    let start = Instant::now();
    let list = reg.probe_all().await;
    assert_eq!(start.elapsed(), Duration::from_secs(15));
    let hung_info = list.iter().find(|p| p.id == "hung").unwrap();
    assert!(hung_info.problem.as_deref().unwrap().contains("too long"));
    assert!(!hung_info.installed || hung_info.problem.is_some());
    let fast_info = list.iter().find(|p| p.id == "fast").unwrap();
    assert!(fast_info.problem.is_none());
}

#[tokio::test(start_paused = true)]
async fn a_timed_out_probe_keeps_what_was_last_known() {
    let a = Scripted::new("a", 0, true, AuthStatus::SignedIn);
    a.edit(|i| i.version = Some("1.2".into()));
    let reg = registry(&[&a]);
    reg.probe_all().await;
    a.set_mode(Mode::Hang);
    let list = reg.probe_all().await;
    assert_eq!(list[0].version.as_deref(), Some("1.2"));
    assert!(list[0].installed);
    assert!(list[0].problem.is_some());
    // and it recovers on the next look
    a.set_mode(Mode::Answer);
    assert!(reg.probe_all().await[0].problem.is_none());
}

#[tokio::test(start_paused = true)]
async fn a_panicking_probe_does_not_take_the_others_down() {
    let bad = Scripted::new("bad", 0, true, AuthStatus::SignedIn);
    bad.set_mode(Mode::Panic);
    let good = Scripted::new("good", 5, true, AuthStatus::SignedIn);
    let reg = registry(&[&bad, &good]);
    let list = reg.probe_all().await;
    assert_eq!(list.len(), 2);
    let bad_info = list.iter().find(|p| p.id == "bad").unwrap();
    assert!(!bad_info.installed);
    assert!(bad_info.problem.is_some());
    assert!(list
        .iter()
        .find(|p| p.id == "good")
        .unwrap()
        .problem
        .is_none());
    // the registry still works afterwards
    assert_eq!(reg.probe_all().await.len(), 2);
}

#[tokio::test(start_paused = true)]
async fn concurrent_refreshes_share_one_look() {
    let a = Scripted::new("a", 1000, true, AuthStatus::SignedIn);
    let (router, _ctx) = serve(registry(&[&a]));
    call(&router, "providers.list").await;
    assert_eq!(a.calls(), 1);
    let start = Instant::now();
    let (r1, r2, r3) = tokio::join!(
        call(&router, "providers.refresh"),
        call(&router, "providers.refresh"),
        call(&router, "providers.refresh"),
    );
    assert_eq!(a.calls(), 2);
    assert_eq!(start.elapsed(), Duration::from_secs(1));
    assert_eq!(r1, r2);
    assert_eq!(r2, r3);
    // a later refresh is a new look
    call(&router, "providers.refresh").await;
    assert_eq!(a.calls(), 3);
}

#[tokio::test(start_paused = true)]
async fn changed_is_sent_only_for_a_real_difference() {
    let a = Scripted::new("a", 0, true, AuthStatus::SignedIn);
    let (router, ctx) = serve(registry(&[&a]));
    let mut rx = ctx.events.subscribe();
    call(&router, "providers.list").await;
    call(&router, "providers.refresh").await;
    call(&router, "providers.refresh").await;
    assert!(rx.try_recv().is_err(), "nothing changed, nothing sent");

    a.edit(|i| i.auth.status = AuthStatus::SignedOut);
    call(&router, "providers.refresh").await;
    let frame = rx.try_recv().expect("a change is announced");
    assert_eq!(frame.event, "providers.changed");
    assert_eq!(frame.data["providers"][0]["auth"]["status"], "signed_out");
    assert!(rx.try_recv().is_err());

    call(&router, "providers.refresh").await;
    assert!(rx.try_recv().is_err(), "the same list again is not news");
}

#[tokio::test(start_paused = true)]
async fn looks_repeat_only_while_someone_is_asking() {
    // nobody ever asks: only the first look happens
    let quiet = Scripted::new("q", 0, true, AuthStatus::SignedIn);
    let (_router, _ctx) = serve(registry(&[&quiet]));
    tokio::time::sleep(Duration::from_secs(20 * 60)).await;
    assert_eq!(quiet.calls(), 1);

    // someone asks: looks continue every 5 minutes ...
    let busy = Scripted::new("b", 0, true, AuthStatus::SignedIn);
    let (router, _ctx2) = serve(registry(&[&busy]));
    call(&router, "providers.list").await;
    tokio::time::sleep(Duration::from_secs(5 * 60 + 5)).await;
    assert_eq!(busy.calls(), 2);
    // ... until they have been quiet for 10 minutes
    tokio::time::sleep(Duration::from_secs(20 * 60)).await;
    assert!(busy.calls() <= 4, "stopped looking: {}", busy.calls());
    let settled = busy.calls();
    tokio::time::sleep(Duration::from_secs(20 * 60)).await;
    assert_eq!(busy.calls(), settled);
}

#[tokio::test(start_paused = true)]
async fn order_is_ready_then_installed_then_the_rest() {
    let missing = Scripted::new("missing", 0, false, AuthStatus::Unknown);
    let out = Scripted::new("out", 0, true, AuthStatus::SignedOut);
    let ready1 = Scripted::new("ready1", 0, true, AuthStatus::SignedIn);
    let unknown = Scripted::new("unknown", 0, true, AuthStatus::Unknown);
    let ready2 = Scripted::new("ready2", 0, true, AuthStatus::SignedIn);
    let missing2 = Scripted::new("missing2", 0, false, AuthStatus::SignedOut);
    let reg = registry(&[&missing, &out, &ready1, &unknown, &ready2, &missing2]);
    let list = reg.probe_all().await;
    assert_eq!(
        ids_of(&list),
        ["ready1", "ready2", "out", "unknown", "missing", "missing2"]
    );
    // the engine's view agrees, and the API too
    assert_eq!(ids_of(&reg.cached()), ids_of(&list));
    let (router, _ctx) = serve(reg);
    let api = call(&router, "providers.list").await;
    assert_eq!(ids(&api), ids_of(&list));
}

#[tokio::test(start_paused = true)]
async fn default_hints_fill_in_for_known_ids_only() {
    let claude = Scripted::new("claude", 0, false, AuthStatus::Unknown);
    let codex = Scripted::new("codex", 0, true, AuthStatus::SignedOut);
    let stranger = Scripted::new("stranger", 0, false, AuthStatus::Unknown);
    let kept = Scripted::new("gemini", 0, false, AuthStatus::Unknown);
    kept.edit(|i| {
        i.install_hint = Some(pp_protocol::api::providers::Hint {
            text: "mine".into(),
            command: None,
            url: None,
        })
    });
    let reg = registry(&[&claude, &codex, &stranger, &kept]);
    let list = reg.probe_all().await;
    let get = |id: &str| list.iter().find(|p| p.id == id).unwrap();

    let hint = get("claude").install_hint.as_ref().unwrap();
    assert!(hint
        .command
        .as_deref()
        .unwrap()
        .contains("claude.ai/install"));
    assert!(hint.url.is_some());
    let sign_in = get("codex").sign_in_hint.as_ref().unwrap();
    assert_eq!(sign_in.command.as_deref(), Some("codex login"));
    assert!(get("codex").install_hint.is_none());
    assert!(get("stranger").install_hint.is_none());
    assert_eq!(get("gemini").install_hint.as_ref().unwrap().text, "mine");
}

#[tokio::test(start_paused = true)]
async fn cached_and_info_ask_nothing_new() {
    let a = Scripted::new("a", 100, true, AuthStatus::SignedIn);
    let reg = registry(&[&a]);
    assert!(reg.cached().is_empty());
    assert!(reg.info("a").is_none());
    assert_eq!(a.calls(), 0);

    reg.probe_all().await;
    assert_eq!(reg.cached().len(), 1);
    assert_eq!(reg.info("a").unwrap().id, "a");
    assert!(reg.info("nope").is_none());
    assert_eq!(a.calls(), 1);

    // a clone sees the same cache
    let clone = reg.clone();
    assert_eq!(clone.info("a").unwrap().id, "a");
    assert_eq!(reg.get("a").unwrap().id(), "a");
    assert_eq!(reg.ids(), ["a"]);
}

#[tokio::test(start_paused = true)]
async fn absurd_results_are_cut() {
    let a = Scripted::new("a", 0, true, AuthStatus::SignedIn);
    a.edit(|i| {
        i.name = "n".repeat(10_000);
        i.problem = Some("é".repeat(10_000));
        i.models = (0..5000)
            .map(|n| ModelInfo {
                id: format!("m{n}"),
                name: "x".repeat(5000),
                description: None,
                is_default: false,
                efforts: Vec::new(),
                default_effort: None,
                images: false,
            })
            .collect();
        i.id = "someone-else".into();
    });
    let list = registry(&[&a]).probe_all().await;
    assert_eq!(list[0].id, "a");
    assert_eq!(list[0].name.chars().count(), 200);
    assert_eq!(list[0].problem.as_ref().unwrap().chars().count(), 1000);
    assert_eq!(list[0].models.len(), 200);
    assert_eq!(list[0].models[0].name.chars().count(), 200);
}

/// A package list that says `newest` of whatever it is asked, and which addresses it was asked.
async fn package_list(newest: &'static str) -> (String, Arc<Mutex<Vec<String>>>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let asked = Arc::new(Mutex::new(Vec::new()));
    let seen = asked.clone();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = listener.accept().await {
            let mut buf = vec![0; 4096];
            let n = s.read(&mut buf).await.unwrap_or(0);
            let head = String::from_utf8_lossy(&buf[..n]).into_owned();
            let path = head.split(' ').nth(1).unwrap_or("").to_owned();
            seen.lock().unwrap().push(path);
            let body = json!({"stable": newest, "latest": newest, "next": "99.0.0-beta.1"});
            let body = body.to_string();
            let _ = s
                .write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .as_bytes(),
                )
                .await;
        }
    });
    (url, asked)
}

/// A program that takes `update` and says so.
fn updater(dir: &std::path::Path) -> String {
    let (name, text) = if cfg!(windows) {
        ("claude.cmd", "@echo off\r\necho asked to %~1\r\n")
    } else {
        ("claude", "#!/bin/sh\necho asked to $1\n")
    };
    let path = dir.join(name);
    std::fs::write(&path, text).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    path.display().to_string()
}

#[tokio::test]
async fn an_agent_that_is_out_of_date_says_so_and_can_be_updated() {
    let dir = tempfile::tempdir().unwrap();
    let program = updater(dir.path());
    let claude = Scripted::new("claude", 0, true, AuthStatus::SignedIn);
    claude.edit(|i| {
        i.version = Some("2.1.332 (Claude Code)".into());
        i.path = Some(program);
    });
    let codex = Scripted::new("codex", 0, false, AuthStatus::Unknown);
    let stranger = Scripted::new("stranger", 0, true, AuthStatus::SignedIn);
    let (url, asked) = package_list("2.1.356").await;
    let r = Registry::asking(vec![claude.clone(), codex, stranger], &url);

    r.probe_all().await;
    let mut update = None;
    for _ in 0..200 {
        update = r.info("claude").and_then(|p| p.update);
        if update.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let update = update.expect("the newer version was noticed");
    assert_eq!(update.version, "2.1.356");
    assert!(update.can_update);
    // Only the one that is installed was asked about, and once: the answer holds for hours.
    r.probe_all().await;
    assert_eq!(
        *asked.lock().unwrap(),
        ["/-/package/@anthropic-ai%2fclaude-code/dist-tags"]
    );
    assert!(r.info("claude").unwrap().update.is_some());

    // An update that changes nothing is not called one.
    let why = r.update("claude").await.unwrap_err();
    assert!(why.contains("asked to update"), "{why}");
    claude.edit(|i| i.version = Some("2.1.356 (Claude Code)".into()));
    let list = r.update("claude").await.unwrap();
    let now = list.iter().find(|p| p.id == "claude").unwrap();
    assert_eq!(now.update, None);
    assert!(r.update("codex").await.is_err());
}
