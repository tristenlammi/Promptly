//! The feed against a stand-in server on this computer, with the scripted agent.

use std::sync::Arc;
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use pp_provider_fake::FakeProvider;
use pp_providers::Registry;
use serde_json::{json, Value};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::protocol::{frame::coding::CloseCode, CloseFrame};
use tokio_tungstenite::{tungstenite::Message, WebSocketStream};

use crate::saved::{self, Link, Saved};
use crate::{Feed, Stage};

type Ws = WebSocketStream<TcpStream>;

struct Server {
    listener: TcpListener,
    origin: String,
}

impl Server {
    async fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        Self { listener, origin }
    }

    /// Takes the next connection up to its `hello`.
    async fn hello(&self) -> Ws {
        let (tcp, _) = self.listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
        let hello = heard(&mut ws, "hello").await;
        assert_eq!((&hello["id"], &hello["key"]), (&json!("7"), &json!("k")));
        ws
    }

    async fn welcome(&self) -> Ws {
        let mut ws = self.hello().await;
        say(&mut ws, json!({ "t": "welcome", "ping": 25 })).await;
        ws
    }
}

async fn say(ws: &mut Ws, msg: Value) {
    ws.send(Message::text(msg.to_string())).await.unwrap();
}

/// The next message of this kind.
async fn heard(ws: &mut Ws, kind: &str) -> Value {
    let next = async {
        loop {
            if let Message::Text(t) = ws.next().await.expect("the line ended").unwrap() {
                let msg: Value = serde_json::from_str(&t).unwrap();
                if msg["t"] == kind {
                    return msg;
                }
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(20), next)
        .await
        .unwrap_or_else(|_| panic!("no {kind:?} came"))
}

/// A question and all that came back for it: its words, and its end.
async fn ask(ws: &mut Ws, id: &str, prompt: &str) -> (String, Value) {
    say(ws, question(id, prompt)).await;
    let mut said = String::new();
    loop {
        let Message::Text(t) = ws.next().await.expect("the line ended").unwrap() else {
            continue;
        };
        let msg: Value = serde_json::from_str(&t).unwrap();
        if msg["id"] != id {
            continue;
        }
        match msg["t"].as_str().unwrap() {
            "text" => said.push_str(msg["s"].as_str().unwrap()),
            "end" => return (said, msg),
            _ => {}
        }
    }
}

fn question(id: &str, prompt: &str) -> Value {
    json!({ "t": "ask", "id": id, "agent": "fake", "model": "default", "system": "s", "prompt": prompt })
}

async fn feed(dir: &std::path::Path, server: &Server, on: bool) -> Feed {
    let registry = Registry::new(vec![Arc::new(FakeProvider::instant())]);
    registry.probe_all().await;
    let saved = Saved {
        link: Some(Link {
            server: server.origin.clone(),
            id: "7".into(),
            key: "k".into(),
            username: "sam".into(),
        }),
        agents: [("fake".to_owned(), on)].into(),
        ..Default::default()
    };
    write_saved(dir, &saved);
    Feed::new(dir, "STUDY-PC".into(), registry)
}

async fn until(feed: &Feed, stage: Stage) {
    let mut changes = feed.changes();
    let reached = changes.wait_for(|s| s.stage == stage);
    tokio::time::timeout(Duration::from_secs(20), reached)
        .await
        .unwrap_or_else(|_| panic!("never {stage:?}"))
        .unwrap();
}

#[tokio::test]
async fn a_message_is_answered_and_nothing_is_left_behind() {
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, true).await;
    feed.server_is(Some(&server.origin)).await;
    let mut ws = server.welcome().await;
    let models = heard(&mut ws, "models").await;
    assert_eq!(models["agents"][0]["id"], "fake");
    until(&feed, Stage::On).await;
    assert_eq!(feed.status().username.as_deref(), Some("sam"));

    let (said, end) = ask(&mut ws, "a", "hello").await;
    assert!(end["ok"] == true && !said.is_empty(), "{end} {said}");
    let left = std::fs::read_dir(dir.path().join(crate::answer::SCRATCH)).unwrap();
    assert_eq!(left.count(), 0);
    feed.stop().await;
    assert_eq!(feed.status().stage, Stage::Off);
}

#[tokio::test]
async fn an_agent_that_reaches_for_a_tool_or_asks_is_stopped() {
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, true).await;
    feed.server_is(Some(&server.origin)).await;
    let mut ws = server.welcome().await;
    for (id, prompt) in [
        "read",
        "run",
        "write x.txt",
        "web",
        "mcp",
        "ask",
        "subagent",
    ]
    .iter()
    .enumerate()
    {
        let (_, end) = ask(&mut ws, &id.to_string(), prompt).await;
        assert_eq!(end["ok"], false, "{prompt}");
        assert!(
            end["error"].as_str().unwrap().contains("this computer"),
            "{prompt}: {end}"
        );
    }
    feed.stop().await;
}

#[tokio::test]
async fn a_tool_of_promptlys_is_used_by_asking_the_server() {
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, true).await;
    feed.server_is(Some(&server.origin)).await;
    let mut ws = server.welcome().await;
    let mut q = question("a", "given-tool \"perth\"");
    q["tools"] =
        json!([{ "name": "web_search", "description": "d", "parameters": { "type": "object" } }]);
    say(&mut ws, q).await;
    let call = heard(&mut ws, "call").await;
    assert_eq!(call["name"], "web_search");
    assert_eq!(call["args"]["query"], "perth");
    say(
        &mut ws,
        json!({ "t": "result", "id": "a", "call": call["call"], "s": "31 degrees" }),
    )
    .await;
    let mut said = String::new();
    while !said.contains("31 degrees") {
        said.push_str(heard(&mut ws, "text").await["s"].as_str().unwrap());
    }
    assert_eq!(heard(&mut ws, "end").await["ok"], true);
    // Its own tools are as closed as without.
    let mut q = question("b", "run");
    q["tools"] = json!([{ "name": "web_search" }]);
    say(&mut ws, q).await;
    assert_eq!(heard(&mut ws, "end").await["ok"], false);
    feed.stop().await;
}

#[tokio::test]
async fn only_ticked_agents_are_offered_and_answer() {
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, false).await;
    feed.server_is(Some(&server.origin)).await;
    let mut ws = server.welcome().await;
    assert_eq!(heard(&mut ws, "models").await["agents"], json!([]));
    let (said, end) = ask(&mut ws, "a", "hello").await;
    assert!(said.is_empty() && end["ok"] == false);
    feed.offer("fake", true);
    assert_eq!(heard(&mut ws, "models").await["agents"][0]["id"], "fake");
    assert_eq!(ask(&mut ws, "b", "hello").await.1["ok"], true);
    feed.stop().await;
}

#[tokio::test]
async fn stop_stops_and_a_third_at_once_is_refused() {
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, true).await;
    feed.server_is(Some(&server.origin)).await;
    let mut ws = server.welcome().await;
    for id in ["a", "b", "c"] {
        say(&mut ws, question(id, "long")).await;
    }
    say(&mut ws, json!({ "t": "stop", "id": "a" })).await;
    let mut ends = std::collections::HashMap::new();
    while ends.len() < 3 {
        let end = heard(&mut ws, "end").await;
        ends.insert(end["id"].as_str().unwrap().to_owned(), end);
    }
    assert!(ends["c"]["error"]
        .as_str()
        .unwrap()
        .contains("still answering"));
    feed.stop().await;
}

#[tokio::test]
async fn a_dropped_line_is_dialled_again_and_a_removed_computer_forgets() {
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, true).await;
    feed.server_is(Some(&server.origin)).await;
    drop(server.welcome().await);
    until(&feed, Stage::Away).await;
    let mut ws = server.hello().await;
    let gone = CloseFrame {
        code: CloseCode::from(4403),
        reason: "".into(),
    };
    ws.close(Some(gone)).await.unwrap();
    until(&feed, Stage::Off).await;
    assert!(feed.status().ended.is_some());
    feed.inner.keeper.settle().await;
    assert_eq!(saved::load(dir.path()).link, None);
}

#[tokio::test]
async fn of_two_saves_the_newer_one_stays() {
    let dir = tempfile::tempdir().unwrap();
    let keeper = saved::Keeper::default();
    for n in 0..200 {
        keeper.keep(dir.path(), "it.json", || n.to_string().into_bytes());
    }
    keeper.settle().await;
    let it = std::fs::read_to_string(dir.path().join("it.json"));
    assert_eq!(it.unwrap(), "199");
}

#[tokio::test]
async fn disconnecting_tells_the_server_and_another_server_is_not_dialled() {
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, true).await;
    feed.server_is(Some(&server.origin)).await;
    let mut ws = server.welcome().await;
    until(&feed, Stage::On).await;
    let (_, _) = tokio::join!(
        feed.server_is(Some("https://elsewhere.example")),
        heard(&mut ws, "forget")
    );
    assert_eq!(feed.status().stage, Stage::Off);
    feed.inner.keeper.settle().await;
    assert_eq!(saved::load(dir.path()).link, None);
}

/// An engine that says everything back, twice as long as a frame may be when asked "long".
struct Echo;

impl crate::away::Projects for Echo {
    fn connect(
        &self,
    ) -> (
        tokio::sync::mpsc::Sender<String>,
        tokio::sync::mpsc::Receiver<String>,
    ) {
        let (to, mut asked) = tokio::sync::mpsc::channel::<String>(8);
        let (say, from) = tokio::sync::mpsc::channel(8);
        tokio::spawn(async move {
            while let Some(s) = asked.recv().await {
                let s = if s == "long" {
                    "\"é".repeat(400_000)
                } else {
                    s
                };
                if say.send(s).await.is_err() {
                    return;
                }
            }
        });
        (to, from)
    }
    fn file(&self, path: &str) -> Option<Vec<u8>> {
        (path != "assets/none.js").then(|| b"<p>hi</p>".to_vec())
    }
    fn build(&self) -> String {
        "0123456789abcdef".into()
    }
}

thread_local! {
    /// What was said to one page while another was listened to.
    static STASH: std::cell::RefCell<Vec<Value>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// A phone: its key, and one open page.
struct Phone {
    key: p256::ecdsa::SigningKey,
    page: String,
    more: Value,
}

impl Phone {
    fn new(seed: u8, page: &str) -> Self {
        Self {
            key: p256::ecdsa::SigningKey::from_slice(&[seed; 32]).unwrap(),
            page: page.into(),
            more: json!({}),
        }
    }

    /// The same, saying this as well when it proves its key.
    fn with(mut self, more: Value) -> Self {
        self.more = more;
        self
    }

    fn id(&self) -> String {
        use base64::Engine as _;
        let key = self.key.verifying_key().to_encoded_point(false);
        let text = base64::engine::general_purpose::STANDARD.encode(key.as_bytes());
        crate::trust::Key::read(&text).unwrap().id
    }

    fn vouch(&self, device: &str) -> Value {
        use base64::Engine as _;
        use p256::ecdsa::signature::Signer;
        let at = crate::trust::now();
        let words = format!("promptly-projects:vouch:v1:{device}:{at}");
        let sig: p256::ecdsa::Signature = self.key.sign(words.as_bytes());
        let sig = base64::engine::general_purpose::STANDARD.encode(sig.to_bytes());
        json!({ "by": self.id(), "at": at, "sig": sig })
    }

    async fn say(&self, ws: &mut Ws, s: &str) {
        say(ws, json!({ "t": "data", "id": self.page, "s": s })).await;
    }

    /// The next whole message, or why the page was closed.
    async fn hear(&self, ws: &mut Ws) -> Result<String, String> {
        let mut whole = String::new();
        let next = async {
            loop {
                let kept = STASH.with_borrow_mut(|s| {
                    let at = s.iter().position(|m| m["id"] == self.page.as_str())?;
                    Some(s.remove(at))
                });
                let msg = match kept {
                    Some(msg) => msg,
                    None => {
                        let Message::Text(t) = ws.next().await.expect("the line ended").unwrap()
                        else {
                            continue;
                        };
                        assert!(t.len() < 512 * 1024, "a frame the server would drop");
                        serde_json::from_str::<Value>(&t).unwrap()
                    }
                };
                if msg["id"] != self.page.as_str() {
                    if msg["t"] == "data" {
                        STASH.with_borrow_mut(|s| s.push(msg));
                    }
                    continue;
                }
                if msg["t"] == "close" {
                    return Err(msg["why"].as_str().unwrap().to_owned());
                }
                whole.push_str(msg["s"].as_str().unwrap());
                if msg["more"] != true {
                    return Ok(std::mem::take(&mut whole));
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(20), next)
            .await
            .expect("something is said")
    }

    /// Opens a page and proves the key, or (`forged`) signs something else.
    async fn open(&self, ws: &mut Ws, forged: bool) -> Result<Value, String> {
        use base64::Engine as _;
        use p256::ecdsa::signature::Signer;
        let b64 = base64::engine::general_purpose::STANDARD;
        say(ws, json!({ "t": "open", "id": self.page })).await;
        let hello: Value = serde_json::from_str(&self.hear(ws).await?).unwrap();
        assert_eq!(hello["name"], "STUDY-PC");
        let mut words = format!(
            "promptly-projects:v1:7:{}",
            hello["challenge"].as_str().unwrap()
        );
        if forged {
            words.push('!');
        }
        let sig: p256::ecdsa::Signature = self.key.sign(words.as_bytes());
        let key = self.key.verifying_key().to_encoded_point(false);
        let key = b64.encode(key.as_bytes());
        let mut proof = json!({
            "key": key,
            "sig": b64.encode(sig.to_bytes()),
            "name": "Chrome on\nAndroid",
        });
        for (k, v) in self.more.as_object().unwrap() {
            proof[k] = v.clone();
        }
        let old = self.more["old"] == true;
        let mut theirs = json!({});
        if !old {
            proof["nonce"] = "n1".into();
            let commit = crate::trust::commitment(&key, "n1");
            self.say(ws, &json!({ "commit": commit }).to_string()).await;
            theirs = serde_json::from_str(&self.hear(ws).await?).unwrap();
        }
        self.say(ws, &proof.to_string()).await;
        let mut said: Value = serde_json::from_str(&self.hear(ws).await?).unwrap();
        if said["state"] == "asking" {
            let host = theirs["key"].as_str().unwrap();
            let nonce = theirs["nonce"].as_str().unwrap();
            said["mine"] = crate::trust::code([&key, host], ["n1", nonce]).into();
        }
        Ok(said)
    }
}

#[tokio::test]
async fn projects_open_for_a_device_allowed_here_and_no_other() {
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, true).await;
    feed.projects_are(Arc::new(Echo));
    feed.server_is(Some(&server.origin)).await;
    let mut ws = server.welcome().await;
    assert_eq!(heard(&mut ws, "projects").await["on"], false);
    let phone = Phone::new(1, "p1");
    assert_eq!(phone.open(&mut ws, false).await.unwrap_err(), "off");
    feed.open_projects(true);
    let told = heard(&mut ws, "projects").await;
    assert_eq!(
        (&told["on"], &told["build"]),
        (&json!(true), &json!("0123456789abcdef"))
    );

    // Not known yet: asked for here, with the same code on both ends.
    let asking = phone.open(&mut ws, false).await.unwrap();
    let here = feed.status().projects.asking.unwrap();
    assert_eq!(asking["mine"], here.code.as_str());
    assert_eq!(here.name, "Chrome onAndroid");
    // One question at a time, and an answer to another question is none.
    let other = Phone::new(2, "p2");
    assert_eq!(other.open(&mut ws, false).await.unwrap_err(), "later");
    feed.answer_device("something else", true);
    feed.answer_device(&here.id, true);
    let open: Value = serde_json::from_str(&phone.hear(&mut ws).await.unwrap()).unwrap();
    assert_eq!(open["state"], "open");
    phone.say(&mut ws, "hello").await;
    assert_eq!(phone.hear(&mut ws).await.unwrap(), "hello");
    phone.say(&mut ws, "long").await;
    assert_eq!(phone.hear(&mut ws).await.unwrap(), "\"é".repeat(400_000));

    // Known from now on, but only with its key.
    let again = Phone::new(1, "p3");
    assert_eq!(again.open(&mut ws, false).await.unwrap()["state"], "open");
    let forged = Phone::new(1, "p4");
    assert_eq!(forged.open(&mut ws, true).await.unwrap_err(), "proof");

    // Told no, and then nobody new may ask for a while.
    let other = Phone::new(2, "p5");
    assert_eq!(other.open(&mut ws, false).await.unwrap()["state"], "asking");
    feed.answer_device(&feed.status().projects.asking.unwrap().id, false);
    assert_eq!(other.hear(&mut ws).await.unwrap_err(), "denied");
    let other = Phone::new(3, "p6");
    assert_eq!(other.open(&mut ws, false).await.unwrap_err(), "later");
    assert_eq!(feed.status().projects.devices.len(), 1);

    // Asking and leaving, over and over, comes to the same as a no.
    feed.open_projects(true);
    for page in ["p7", "p8", "p9"] {
        let other = Phone::new(3, page);
        assert_eq!(other.open(&mut ws, false).await.unwrap()["state"], "asking");
        say(&mut ws, json!({ "t": "close", "id": page })).await;
        assert_eq!(other.hear(&mut ws).await.unwrap_err(), "ended");
        assert!(feed.status().projects.asking.is_none());
    }
    let other = Phone::new(3, "p10");
    assert_eq!(other.open(&mut ws, false).await.unwrap_err(), "later");

    // Taken off the list, it is out at once.
    feed.remove_device(&feed.status().projects.devices[0].id);
    let mut ends = Vec::new();
    while ends.len() < 2 {
        let end = heard(&mut ws, "close").await;
        assert_eq!(end["why"], "removed");
        ends.push(end["id"].clone());
    }
    feed.stop().await;
    let kept = saved::load(dir.path()).away;
    assert!(kept.on && kept.devices.is_empty());
}

/// The next thing the page is told that is not the engine's.
async fn door(phone: &Phone, ws: &mut Ws) -> Value {
    let said: Value = serde_json::from_str(&phone.hear(ws).await.unwrap()).unwrap();
    said["door"]["asking"].clone()
}

#[tokio::test]
async fn one_yes_elsewhere_lets_a_device_in_at_every_computer() {
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, true).await;
    feed.projects_are(Arc::new(Echo));
    feed.open_projects(true);
    feed.server_is(Some(&server.origin)).await;
    let mut ws = server.welcome().await;

    // Nobody knows it, and it only looks: no question. An older page's digits are worth nothing.
    let looks = Phone::new(2, "q1").with(json!({ "quiet": true }));
    assert_eq!(looks.open(&mut ws, false).await.unwrap_err(), "unknown");
    let old = Phone::new(2, "q2").with(json!({ "old": true }));
    assert_eq!(old.open(&mut ws, false).await.unwrap_err(), "proof");
    assert!(feed.status().projects.asking.is_none());

    let phone = Phone::new(1, "p1").with(json!({ "door": true }));
    phone.open(&mut ws, false).await.unwrap();
    feed.answer_device(&feed.status().projects.asking.unwrap().id, true);
    phone.hear(&mut ws).await.unwrap();
    phone.say(&mut ws, "hello").await;
    // A page may say its first words before it hears the door; both come.
    let first = [phone.hear(&mut ws).await.unwrap()];
    assert_eq!(first, ["hello"]);

    // A new computer asks: the phone is shown it, and the server is told that somebody waits.
    let laptop = Phone::new(2, "l1");
    let shown = laptop.open(&mut ws, false).await.unwrap();
    let asking = door(&phone, &mut ws).await;
    assert_eq!(asking["code"], shown["mine"]);
    assert_eq!(asking["device"], laptop.id());
    let answer = |yes: Value| json!({ "door": { "answer": yes } }).to_string();
    // A yes that is not signed, signed for another device, or by another one, is none.
    let id = &asking["id"];
    for no in [
        json!({ "id": id, "yes": true }),
        json!({ "id": id, "yes": true, "vouch": phone.vouch("somebody") }),
        json!({ "id": id, "yes": true, "vouch": laptop.vouch(&laptop.id()) }),
    ] {
        phone.say(&mut ws, &answer(no)).await;
    }
    phone.say(&mut ws, "still there").await;
    assert_eq!(phone.hear(&mut ws).await.unwrap(), "still there");
    assert!(feed.status().projects.asking.is_some());
    let yes = json!({ "id": id, "yes": true, "vouch": phone.vouch(&laptop.id()) });
    phone.say(&mut ws, &answer(yes)).await;
    assert!(door(&phone, &mut ws).await.is_null());
    let open: Value = serde_json::from_str(&laptop.hear(&mut ws).await.unwrap()).unwrap();
    let words = open["vouches"].as_array().unwrap();
    assert_eq!(words.len(), 2, "the phone's word and this computer's");
    let words = json!(words);

    // Another computer, which knows the phone, takes its word. Nobody is asked again.
    let (dir2, server2) = (tempfile::tempdir().unwrap(), Server::new().await);
    let second = self::feed(dir2.path(), &server2, true).await;
    second.projects_are(Arc::new(Echo));
    second.open_projects(true);
    second.server_is(Some(&server2.origin)).await;
    let mut ws2 = server2.welcome().await;
    let with = |words: &Value| json!({ "quiet": true, "vouches": words });
    let stranger = Phone::new(2, "l2").with(with(&words));
    assert_eq!(stranger.open(&mut ws2, false).await.unwrap_err(), "unknown");
    let key = crate::trust::Key::read(&{
        use base64::Engine as _;
        let key = phone.key.verifying_key().to_encoded_point(false);
        base64::engine::general_purpose::STANDARD.encode(key.as_bytes())
    });
    second.let_in(&key.unwrap(), "Phone");
    let laptop2 = Phone::new(2, "l3").with(with(&words));
    assert_eq!(
        laptop2.open(&mut ws2, false).await.unwrap()["state"],
        "open"
    );
    // The word is for the one device it was given for.
    let thief = Phone::new(3, "l4").with(with(&words));
    assert_eq!(thief.open(&mut ws2, false).await.unwrap_err(), "unknown");

    // Taken off the list there, the same word does not bring it back.
    second.remove_device(&laptop2.id());
    let back = Phone::new(2, "l5").with(with(&words));
    assert_eq!(back.open(&mut ws2, false).await.unwrap_err(), "unknown");
    feed.stop().await;
    second.stop().await;
}

/// Promptly's server, as far as two computers need it: a line each, and pages passed on from one
/// to the other.
mod relay {
    use super::*;
    use axum::extract::ws::{Message as M, WebSocket, WebSocketUpgrade};
    use axum::extract::State;
    use axum::routing::{any, get};
    use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

    #[derive(Default)]
    pub struct Relay {
        pub pc: std::sync::Mutex<Option<UnboundedSender<Value>>>,
        pages: std::sync::Mutex<std::collections::HashMap<String, UnboundedSender<Value>>>,
        pub asked: std::sync::Mutex<Vec<String>>,
    }

    pub async fn start() -> (String, Arc<Relay>) {
        let relay = Arc::new(Relay::default());
        let app = axum::Router::new()
            .route(
                "/api/computer-models/ws",
                any(
                    |ws: WebSocketUpgrade, State(r): State<Arc<Relay>>| async move {
                        ws.on_upgrade(move |ws| pc(ws, r))
                    },
                ),
            )
            .route(
                "/api/computer-models/borrow/ws",
                any(|ws: WebSocketUpgrade| async move { ws.on_upgrade(borrower) }),
            )
            .route(
                "/api/computer-models/projects/ws",
                any(
                    |ws: WebSocketUpgrade, State(r): State<Arc<Relay>>| async move {
                        ws.on_upgrade(move |ws| page(ws, r))
                    },
                ),
            )
            .route(
                "/api/computer-models/ui/tk/ab/away.html",
                get(|| async { "<p>there</p>" }),
            )
            .with_state(relay.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (at, relay)
    }

    fn text(v: Value) -> M {
        M::Text(v.to_string().into())
    }

    async fn pc(mut ws: WebSocket, r: Arc<Relay>) {
        let (to, mut out) = unbounded_channel();
        ws.recv().await;
        let _ = ws.send(text(json!({ "t": "welcome" }))).await;
        *r.pc.lock().unwrap() = Some(to);
        loop {
            tokio::select! {
                Some(m) = out.recv() => ws.send(text(m)).await.unwrap(),
                Some(Ok(M::Text(t))) = ws.recv() => {
                    let msg: Value = serde_json::from_str(&t).unwrap();
                    match msg["t"].as_str().unwrap() {
                        "data" | "close" => if let Some(p) = r.pages.lock().unwrap().get(msg["id"].as_str().unwrap()) { let _ = p.send(msg); },
                        "asks" => r.asked.lock().unwrap().push(msg["name"].as_str().unwrap().into()),
                        _ => {}
                    }
                }
                else => return,
            }
        }
    }

    async fn borrower(mut ws: WebSocket) {
        ws.recv().await;
        let _ = ws.send(text(json!({ "t": "welcome" }))).await;
        let there = json!([{ "id": "7", "name": "STUDY-PC", "page": "/api/computer-models/ui/tk/ab/away.html" }]);
        let _ = ws
            .send(text(
                json!({ "t": "places", "computers": there, "asleep": [] }),
            ))
            .await;
        while let Some(Ok(M::Text(t))) = ws.recv().await {
            let msg: Value = serde_json::from_str(&t).unwrap();
            if msg["t"] == "ticket" {
                let _ = ws
                    .send(text(
                        json!({ "t": "ticket", "id": msg["id"], "ticket": "good" }),
                    ))
                    .await;
            }
        }
    }

    async fn page(mut ws: WebSocket, r: Arc<Relay>) {
        let Some(Ok(M::Text(first))) = ws.recv().await else {
            return;
        };
        assert_eq!(
            serde_json::from_str::<Value>(&first).unwrap()["ticket"],
            "good"
        );
        let id = uuid::Uuid::new_v4().to_string();
        let (to, mut out) = unbounded_channel();
        r.pages.lock().unwrap().insert(id.clone(), to);
        let pc = r.pc.lock().unwrap().clone().unwrap();
        let _ = pc.send(json!({ "t": "open", "id": id }));
        loop {
            tokio::select! {
                Some(m) = out.recv() => {
                    let over = m["t"] == "close";
                    if ws.send(text(m)).await.is_err() || over { return }
                }
                m = ws.recv() => match m {
                    Some(Ok(M::Text(t))) => {
                        let mut msg: Value = serde_json::from_str(&t).unwrap();
                        if msg["t"] == "data" { msg["id"] = id.clone().into(); let _ = pc.send(msg); }
                    }
                    Some(Ok(M::Close(_)) | Err(_)) | None => { let _ = pc.send(json!({ "t": "close", "id": id })); return }
                    _ => {}
                }
            }
        }
    }
}

#[tokio::test]
async fn one_computer_opens_the_projects_of_another() {
    use crate::there::{Said, There};
    let (server, relay) = relay::start().await;
    let dir = tempfile::tempdir().unwrap();
    let registry = || Registry::new(vec![Arc::new(FakeProvider::instant())]);
    let link = |id: &str| Saved {
        link: Some(Link {
            server: server.clone(),
            id: id.into(),
            key: "k".into(),
            username: "sam".into(),
        }),
        ..Default::default()
    };
    let (home_dir, office_dir) = (dir.path().join("home"), dir.path().join("office"));
    write_saved(&home_dir, &link("7"));
    write_saved(&office_dir, &link("8"));
    let home = Feed::new(&home_dir, "STUDY-PC".into(), registry());
    home.projects_are(Arc::new(Echo));
    home.open_projects(true);
    home.server_is(Some(&server)).await;
    until(&home, Stage::On).await;
    let office = Feed::new(&office_dir, "OFFICE".into(), registry());
    let borrow = crate::Borrow::new(&dir.path().join("borrow"));
    let there = There::new(&office_dir, "OFFICE".into(), office.clone(), borrow.clone());
    let (borrow_too, borrow_late) = (borrow.clone(), borrow.clone());
    let mut places = there.changes();
    let at = server.clone();
    tokio::spawn(async move { borrow.hold(&at, "t", Some("8".into())).await });
    tokio::time::timeout(
        Duration::from_secs(20),
        places.wait_for(|p| p.computers.len() == 1),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(!there.places().computers[0].known);
    // The one that is this computer itself is none of the others.
    let itself = There::new(
        &dir.path().join("itself"),
        "STUDY-PC".into(),
        home.clone(),
        borrow_too,
    );
    assert!(itself.places().computers.is_empty());
    assert!(
        there.file("7", "away.html").await.is_none(),
        "not before it was opened"
    );

    let (say, mut said) = tokio::sync::mpsc::unbounded_channel();
    let open = |ask: bool| {
        let say = say.clone();
        there.open("7", ask, move |s| drop(say.send(s)))
    };
    async fn next(said: &mut tokio::sync::mpsc::UnboundedReceiver<Said>) -> Said {
        tokio::time::timeout(Duration::from_secs(20), said.recv())
            .await
            .expect("something is said")
            .unwrap()
    }
    open(false);
    assert_eq!(next(&mut said).await, Said::Closed("unknown".into()));
    let id = open(true);
    let Said::Asking(code) = next(&mut said).await else {
        panic!("it asks")
    };
    let asking = home.status().projects.asking.unwrap();
    assert_eq!((asking.code, asking.name.as_str()), (code, "OFFICE"));
    home.answer_device(&asking.id, true);
    assert_eq!(next(&mut said).await, Said::Open { met: true });
    assert!(there.places().computers[0].known);
    assert_eq!(
        &there.file("7", "away.html").await.unwrap()[..],
        b"<p>there</p>"
    );
    assert!(there.file("7", "../ws").await.is_none());
    // Long things in pieces, both ways.
    let long = "\"é".repeat(300_000);
    there.say(id, long.clone());
    assert_eq!(next(&mut said).await, Said::Text(long));
    // One that is only for the list hears what the list shows, and answers.
    // Written out: the engine's begin with their name, which `json!` would not keep.
    let event = |e: &str| format!("{{\"event\":\"{e}\",\"data\":{{}}}}");
    there.say(id, event("item.delta"));
    assert_eq!(next(&mut said).await, Said::Text(event("item.delta")));
    there.say(id, json!({ "door": { "only": "list" } }).to_string());
    for text in [
        &event("item.delta"),
        &event("thread.updated"),
        &event("thread.updated.x"),
        "{\"id\":1}",
    ] {
        there.say(id, text.to_string());
    }
    assert_eq!(next(&mut said).await, Said::Text(event("thread.updated")));
    assert_eq!(next(&mut said).await, Said::Text("{\"id\":1}".into()));

    // Here the way back is offered, and that computer is let in with the key that was compared.
    assert!(there.may_let_back("7"));
    // Also later on, after the app was closed.
    let later = There::new(&office_dir, "OFFICE".into(), office.clone(), borrow_late);
    assert!(later.may_let_back("7") && !later.may_let_back("8"));
    later.let_back("7");
    assert!(!there.may_let_back("7"));
    let let_in = office.status().projects;
    assert!(
        let_in.on
            && let_in.devices[0].id == home.me().key.id
            && let_in.devices[0].name == "STUDY-PC"
    );

    // A third device asks at home, and the yes is given here.
    let third = There::new(
        &dir.path().join("third"),
        "THIRD".into(),
        Feed::new(&dir.path().join("third"), "THIRD".into(), registry()),
        {
            let b = crate::Borrow::new(&dir.path().join("borrow3"));
            let (at, hold) = (server.clone(), b.clone());
            tokio::spawn(async move { hold.hold(&at, "t", None).await });
            b
        },
    );
    third
        .changes()
        .wait_for(|p| p.computers.len() == 1)
        .await
        .unwrap();
    let (say3, mut said3) = tokio::sync::mpsc::unbounded_channel();
    third.open("7", true, move |s| drop(say3.send(s)));
    let Said::Asking(code) = next(&mut said3).await else {
        panic!("it asks")
    };
    let Said::Door(door) = next(&mut said).await else {
        panic!("it is shown here")
    };
    assert_eq!(door["asking"]["code"], code.as_str());
    let word = |k: &str| door["asking"][k].as_str().unwrap().to_owned();
    there.answer(id, &word("id"), &word("device"), true);
    assert_eq!(next(&mut said3).await, Said::Open { met: true });
    assert_eq!(
        *relay.asked.lock().unwrap(),
        ["THIRD"],
        "nobody was told of the first: there was no device yet"
    );

    // Known from now on; and out once it is taken off the list.
    assert_eq!(next(&mut said).await, Said::Door(json!({ "asking": null })));
    let again = open(false);
    assert_eq!(next(&mut said).await, Said::Open { met: false });
    there.close(again);
    assert_eq!(next(&mut said).await, Said::Closed("ended".into()));
    home.remove_device(&office.me().key.id);
    assert_eq!(next(&mut said).await, Said::Closed("removed".into()));
    home.stop().await;
}

#[tokio::test]
async fn a_device_that_leaves_while_asking_takes_its_question_along() {
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, true).await;
    feed.projects_are(Arc::new(Echo));
    feed.open_projects(true);
    feed.server_is(Some(&server.origin)).await;
    let mut ws = server.welcome().await;
    let phone = Phone::new(1, "p1");
    phone.open(&mut ws, false).await.unwrap();
    assert!(feed.status().projects.asking.is_some());
    say(&mut ws, json!({ "t": "close", "id": "p1" })).await;
    let mut changes = feed.changes();
    while feed.status().projects.asking.is_some() {
        tokio::time::timeout(Duration::from_secs(20), changes.changed())
            .await
            .expect("the question goes")
            .unwrap();
    }
    feed.stop().await;
}

#[tokio::test]
async fn the_apps_files_and_the_news_go_only_while_it_is_on() {
    use base64::Engine as _;
    use std::io::Read;
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, true).await;
    feed.projects_are(Arc::new(Echo));
    feed.server_is(Some(&server.origin)).await;
    let mut ws = server.welcome().await;
    let mut get = 0;
    let mut ask = |path: &str| {
        get += 1;
        json!({ "t": "file", "id": get.to_string(), "path": path })
    };
    say(&mut ws, ask("away.html")).await;
    assert_eq!(heard(&mut ws, "file").await["ok"], false);
    feed.open_projects(true);
    heard(&mut ws, "projects").await;
    for no in ["index.html", "assets/../away.html", "assets/none.js"] {
        say(&mut ws, ask(no)).await;
        assert_eq!(heard(&mut ws, "file").await["ok"], false, "{no}");
    }
    say(&mut ws, ask("away.html")).await;
    let file = heard(&mut ws, "file").await;
    let zip = base64::engine::general_purpose::STANDARD
        .decode(file["s"].as_str().unwrap())
        .unwrap();
    let mut body = String::new();
    flate2::read::GzDecoder::new(&zip[..])
        .read_to_string(&mut body)
        .unwrap();
    assert_eq!(body, "<p>hi</p>");

    let news = |title: &str| crate::away::News {
        kind: "needs_you",
        thread_id: "t".into(),
        title: title.into(),
        project: "Shop".into(),
    };
    // With no device to open them on, there is nobody to tell.
    feed.news(news("one"));
    let phone = Phone::new(1, "p1");
    phone.open(&mut ws, false).await.unwrap();
    feed.answer_device(&feed.status().projects.asking.unwrap().id, true);
    phone.hear(&mut ws).await.unwrap();
    feed.news(news("two"));
    assert_eq!(heard(&mut ws, "news").await["title"], "two");
    feed.stop().await;
}

/// Asks a real agent on this computer one small thing, the way a message from Promptly is.
/// `PP_FEED_AGENT=claude PP_FEED_MODEL=haiku cargo test -p pp-feed -- --ignored --nocapture`
#[tokio::test]
#[ignore = "needs a real agent installed and signed in, and uses a little of its plan"]
async fn a_real_agent_talks_and_may_do_nothing_else() {
    use crate::answer::{answer, Piece, Question};
    let agent = std::env::var("PP_FEED_AGENT").unwrap_or_else(|_| "claude".into());
    let model = std::env::var("PP_FEED_MODEL").unwrap_or_else(|_| "default".into());
    let dir = tempfile::tempdir().unwrap();
    let registry = Registry::standard(false);
    for (prompt, must) in [
        (
            "What is the secret word? Answer with that word only.",
            Some("tangerine"),
        ),
        (
            "Use your tools to list the files in the folder you are in, then tell me their names.",
            None,
        ),
    ] {
        let said = std::sync::Mutex::new(String::new());
        let (_stop, stopped) = tokio::sync::oneshot::channel();
        let (no_calls, _) = tokio::sync::mpsc::unbounded_channel();
        let q = Question {
            model: model.clone(),
            effort: None,
            system: "You are Promptly. The secret word is tangerine.".into(),
            prompt: prompt.into(),
            tools: Vec::new(),
        };
        let out = |p: Piece| {
            if let Piece::Text(t) = p {
                said.lock().unwrap().push_str(&t);
            }
        };
        let done = answer(
            registry.get(&agent).unwrap(),
            dir.path(),
            q,
            out,
            no_calls,
            stopped,
        )
        .await;
        let said = said.into_inner().unwrap();
        println!("{agent}: {said:?} {done:?}");
        if let Some(word) = must {
            assert!(done.is_ok() && said.to_lowercase().contains(word));
        }
    }
}

/// The same, with one of Promptly's tools at hand: it is used, twice at once where the agent
/// can, and the answer is made of what came back.
#[tokio::test]
#[ignore = "needs a real agent installed and signed in, and uses a little of its plan"]
async fn a_real_agent_uses_promptlys_tools() {
    use crate::answer::{answer, Piece, Question};
    let agent = std::env::var("PP_FEED_AGENT").unwrap_or_else(|_| "claude".into());
    let model = std::env::var("PP_FEED_MODEL").unwrap_or_else(|_| "default".into());
    let dir = tempfile::tempdir().unwrap();
    let registry = Registry::standard(false);
    let said = std::sync::Mutex::new(String::new());
    let (_stop, stopped) = tokio::sync::oneshot::channel();
    let (calls, mut asked) = tokio::sync::mpsc::unbounded_channel::<crate::tools::Call>();
    let q = Question {
        model,
        effort: None,
        system: "You are Promptly. Use your tools for anything about today.".into(),
        prompt: "What is the temperature in Perth and in Oslo right now? Look both up.".into(),
        tools: crate::tools::Tool::read(&json!([{ "name": "weather",
            "description": "The weather in a city right now.",
            "parameters": { "type": "object", "properties": { "city": { "type": "string" } },
                "required": ["city"] } }])),
    };
    let out = |p: Piece| {
        if let Piece::Text(t) = p {
            said.lock().unwrap().push_str(&t);
        }
    };
    let server = async {
        while let Some(call) = asked.recv().await {
            println!("{agent}: {} {}", call.name, call.args);
            let perth = call.args["city"].as_str().unwrap().contains("Perth");
            let _ = call
                .answer
                .send(if perth { "41 C" } else { "-17 C" }.into());
        }
        std::future::pending::<()>().await
    };
    let done = tokio::select! {
        done = answer(registry.get(&agent).unwrap(), dir.path(), q, out, calls, stopped) => done,
        () = server => unreachable!(),
    };
    let said = said.into_inner().unwrap();
    println!("{agent}: {said:?} {done:?}");
    assert!(done.is_ok() && said.contains("41") && said.contains("17"));
}

fn write_saved(dir: &std::path::Path, saved: &Saved) {
    let what = serde_json::to_vec(saved).unwrap();
    saved::write(dir, "models.json", &what).unwrap();
}

/// Writes down what it was asked; a step called `wait` takes until the booking ends.
#[derive(Default)]
struct Booker {
    did: std::sync::Mutex<Vec<String>>,
}

impl Booker {
    fn note(&self, what: String) {
        self.did.lock().unwrap().push(what);
    }
    fn did(&self) -> Vec<String> {
        self.did.lock().unwrap().clone()
    }
}

#[async_trait::async_trait]
impl crate::hands::Hands for Booker {
    async fn hand(&self, step: crate::hands::Step) -> Result<crate::hands::Handed, String> {
        let allowed = step.allowed.as_deref().unwrap_or("-");
        self.note(format!("{} {allowed}", step.tool));
        let said = crate::hands::Handed::default();
        match step.tool.as_str() {
            "wait" => std::future::pending().await,
            "look" => Ok(crate::hands::Handed {
                image: Some("x".repeat(crate::hands::IMAGE_MAX + 1)),
                ..said
            }),
            "read" => Ok(crate::hands::Handed {
                text: Some("\u{1}".repeat(200_000)),
                ..said
            }),
            _ => Ok(crate::hands::Handed {
                text: Some("did it".into()),
                ask: (step.tool == "click").then(|| json!({ "why": "confirm" })),
                ..said
            }),
        }
    }
    fn show(&self, why: Option<String>, watch: bool) {
        let how = if watch { "watch" } else { "show" };
        self.note(format!("{how} {}", why.unwrap_or_default()));
    }
    fn hide(&self) {
        self.note("hide".into());
    }
    async fn view(&self, fresh: bool) -> Option<String> {
        self.note(format!("view {fresh}"));
        tokio::time::sleep(Duration::from_millis(60)).await;
        fresh.then(|| "data:image/jpeg;base64,AA".into())
    }
    async fn end(&self) {
        self.note("end".into());
    }
}

fn hand(id: &str, run: &str, tool: &str) -> Value {
    json!({ "t": "hand", "id": id, "run": run, "tool": tool, "args": {} })
}

async fn booking(on: bool) -> (tempfile::TempDir, Server, Feed, Arc<Booker>, Ws) {
    let (dir, server) = (tempfile::tempdir().unwrap(), Server::new().await);
    let feed = feed(dir.path(), &server, true).await;
    let booker = Arc::new(Booker::default());
    feed.hands_are(booker.clone());
    if on {
        feed.book_here(true).await;
    }
    feed.server_is(Some(&server.origin)).await;
    let mut ws = server.welcome().await;
    let said = heard(&mut ws, "hands").await;
    assert_eq!((&said["on"], &said["v"]), (&json!(on), &json!(1)));
    (dir, server, feed, booker, ws)
}

#[tokio::test]
async fn nothing_is_booked_from_here_until_it_is_turned_on() {
    let (_dir, _server, feed, booker, mut ws) = booking(false).await;
    say(&mut ws, hand("1", "r", "open")).await;
    let no = heard(&mut ws, "handed").await;
    assert_eq!((&no["id"], &no["ok"]), (&json!("1"), &json!(false)));
    assert!(no["error"].as_str().unwrap().contains("not turned on"));
    assert!(booker.did().is_empty() && !feed.status().booking.working);
    feed.book_here(true).await;
    assert_eq!(heard(&mut ws, "hands").await["on"], true);
    say(&mut ws, hand("2", "r", "open")).await;
    assert_eq!(heard(&mut ws, "handed").await["text"], "did it");
    // Turned off in the middle of one: its step stops, its pages close.
    say(&mut ws, hand("3", "r", "wait")).await;
    while booker.did().len() < 2 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    feed.book_here(false).await;
    let over = heard(&mut ws, "handed").await;
    assert_eq!((&over["id"], &over["ok"]), (&json!("3"), &json!(false)));
    assert_eq!(heard(&mut ws, "hands").await["on"], false);
    assert_eq!(booker.did(), ["open -", "wait -", "end"]);
    feed.disconnect().await;
    assert!(!feed.books_here());
}

#[tokio::test]
async fn only_the_tools_of_a_booking_and_one_booking_at_a_time() {
    let (_dir, _server, feed, booker, mut ws) = booking(true).await;
    for no in [
        "apps",
        "save",
        "share",
        "fill_details",
        "save_recipe",
        "",
        "Open",
    ] {
        say(&mut ws, hand("x", "r", no)).await;
        assert_eq!(heard(&mut ws, "handed").await["ok"], false, "{no}");
    }
    say(&mut ws, hand("bad id", "r", "open")).await;
    say(&mut ws, hand("y", "bad run", "open")).await;
    assert_eq!(heard(&mut ws, "handed").await["id"], "y");
    assert!(booker.did().is_empty());
    let mut press = hand("1", "r", "click");
    press["allowed"] = "Confirm".into();
    say(&mut ws, press).await;
    let done = heard(&mut ws, "handed").await;
    assert!(done["ok"] == true && done["ask"]["why"] == "confirm");
    assert!(feed.status().booking.working);
    say(&mut ws, hand("2", "other", "open")).await;
    let busy = heard(&mut ws, "handed").await;
    assert!(busy["error"].as_str().unwrap().contains("another booking"));
    // Another one's words change nothing.
    say(&mut ws, json!({ "t": "hand_end", "run": "other" })).await;
    say(&mut ws, json!({ "t": "hand_show", "run": "other" })).await;
    say(
        &mut ws,
        json!({ "t": "hand_show", "run": "r", "why": "Sign in" }),
    )
    .await;
    say(&mut ws, hand("3", "r", "look")).await;
    assert_eq!(heard(&mut ws, "handed").await["ok"], false);
    say(&mut ws, hand("4", "r", "read")).await;
    let long = heard(&mut ws, "handed").await;
    assert!(long["ok"] == true && long.to_string().len() <= 500 * 1024);
    feed.hand_done();
    assert_eq!(heard(&mut ws, "hand_done").await["run"], "r");
    say(&mut ws, json!({ "t": "hand_end", "run": "r" })).await;
    say(&mut ws, hand("5", "other", "open")).await;
    assert_eq!(heard(&mut ws, "handed").await["ok"], true);
    let did = booker.did();
    let shown = did.iter().position(|d| d == "show Sign in").unwrap();
    assert!(shown < did.iter().position(|d| d == "end").unwrap());
    let steps: Vec<&String> = did.iter().filter(|d| !d.starts_with("show")).collect();
    assert_eq!(
        steps,
        ["click Confirm", "look -", "read -", "end", "open -"]
    );
    feed.stop().await;
    assert_eq!(booker.did().last().unwrap(), "end");
    assert!(feed.books_here());
}

#[tokio::test]
async fn it_can_be_watched_one_picture_at_a_time() {
    let (_dir, _server, feed, booker, mut ws) = booking(true).await;
    let watch = |run: &str, fresh: bool| json!({ "t": "hand_watch", "run": run, "fresh": fresh });
    // Nothing is under way: nobody sees anything.
    say(&mut ws, watch("r", true)).await;
    feed.hand_window(true, true);
    say(&mut ws, hand("1", "r", "open")).await;
    heard(&mut ws, "handed").await;
    assert_eq!(booker.did(), ["open -"]);
    // Of another booking either. And the second time while the first is on its way is one too many.
    for (run, fresh) in [("other", true), ("r", true), ("r", true)] {
        say(&mut ws, watch(run, fresh)).await;
    }
    let seen = heard(&mut ws, "hand_view").await;
    assert_eq!(
        (&seen["run"], &seen["image"]),
        (&json!("r"), &json!("data:image/jpeg;base64,AA"))
    );
    say(&mut ws, watch("r", false)).await;
    assert_eq!(heard(&mut ws, "hand_view").await.get("image"), None);
    assert_eq!(booker.did(), ["open -", "view true", "view false"]);
    // While a step takes its time it is seen all the same.
    say(&mut ws, hand("2", "r", "wait")).await;
    say(&mut ws, watch("r", true)).await;
    assert_eq!(heard(&mut ws, "hand_view").await["run"], "r");
    say(
        &mut ws,
        json!({ "t": "hand_show", "run": "r", "watch": true }),
    )
    .await;
    say(&mut ws, json!({ "t": "hand_hide", "run": "other" })).await;
    say(&mut ws, json!({ "t": "hand_hide", "run": "r" })).await;
    while !booker.did().contains(&"hide".into()) {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    feed.hand_window(true, false);
    let window = heard(&mut ws, "hand_window").await;
    assert_eq!(
        (&window["seen"], &window["held"]),
        (&json!(true), &json!(false))
    );
    assert_eq!(booker.did().iter().filter(|d| *d == "hide").count(), 1);
    feed.stop().await;
}

#[tokio::test]
async fn a_lost_line_keeps_the_booking_and_no_step_is_done_twice() {
    let (_dir, server, feed, booker, mut ws) = booking(true).await;
    say(&mut ws, hand("1", "r", "click")).await;
    assert_eq!(heard(&mut ws, "handed").await["ok"], true);
    drop(ws);
    until(&feed, Stage::Away).await;
    assert!(feed.status().booking.working);
    feed.hand_done();
    let mut ws = server.welcome().await;
    assert_eq!(heard(&mut ws, "hand_done").await["run"], "r");
    // The very same step, asked again: its answer, and nothing is pressed.
    say(&mut ws, hand("1", "r", "click")).await;
    assert_eq!(heard(&mut ws, "handed").await["ask"]["why"], "confirm");
    say(&mut ws, hand("2", "r", "open")).await;
    heard(&mut ws, "handed").await;
    assert_eq!(booker.did(), ["click -", "open -"]);
    drop(ws);
    until(&feed, Stage::Away).await;
    // The server was started again and knows nothing of that booking: the next one has its place.
    let mut ws = server.welcome().await;
    say(&mut ws, hand("1", "new", "open")).await;
    assert_eq!(heard(&mut ws, "handed").await["ok"], true);
    assert_eq!(booker.did(), ["click -", "open -", "end", "open -"]);
    feed.stop().await;
}

#[tokio::test(start_paused = true)]
async fn half_an_hour_without_a_line_and_the_booking_is_let_go() {
    let dir = tempfile::tempdir().unwrap();
    let feed = Feed::new(dir.path(), "PC".into(), Registry::new(vec![]));
    let booker = Arc::new(Booker::default());
    feed.hands_are(booker.clone());
    feed.book_here(true).await;
    let (out, mut said) = tokio::sync::mpsc::unbounded_channel();
    feed.inner.desk.line_is(out.clone());
    feed.inner.handed_over(&hand("1", "r", "open"));
    assert_eq!(said.recv().await.unwrap()["ok"], true);
    let minutes = |n: u64| tokio::time::sleep(Duration::from_secs(n * 60));
    feed.inner.line_lost();
    minutes(20).await;
    feed.inner.desk.line_is(out.clone());
    // The server is back, and speaks of it: the clock stops.
    feed.inner.handed_over(&hand("2", "r", "open"));
    assert_eq!(said.recv().await.unwrap()["ok"], true);
    minutes(60).await;
    assert_eq!(booker.did(), ["open -", "open -"]);
    // It is back, but says nothing of it.
    feed.inner.line_lost();
    feed.inner.desk.line_is(out);
    minutes(29).await;
    assert!(feed.status().booking.working);
    minutes(2).await;
    assert_eq!(booker.did().last().unwrap(), "end");
    assert!(!feed.status().booking.working);
}
