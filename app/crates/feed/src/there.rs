//! The other way round of [`crate::away`]: this computer opens the projects of another one of
//! the person's, the way their phone does.
//!
//! Which computers there are, and a ticket for each connection to one, come over the line that
//! [`crate::Borrow`] holds. The other computer decides whether this one may ([`crate::trust`]);
//! this one tells it its key, and remembers where the person opened something: only there does it
//! go by itself. Somebody who got into the account could have connected a computer of theirs.
//!
//! What is said over a connection is the engine's own protocol, and passed on unread, but for
//! what stands beside it: the question whether a further device may be let in.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::Message;

use crate::trust::{self, Key, Me, Vouch};
use crate::{lock, Borrow, Feed};

const FILE: &str = "there.json";
const DIAL_LIMIT: Duration = Duration::from_secs(20);
const PING: Duration = Duration::from_secs(25);
/// Nothing heard for this long: there is no connection any more.
const SILENT: Duration = Duration::from_secs(70);
/// The server passes on frames of 512 KB; text at most doubles on its way into JSON.
const PIECE: usize = 200 * 1024;
const MOST_IN: usize = 16 * 1024 * 1024;
const MOST_FILE: u64 = 40 * 1024 * 1024;
const MOST_KEPT: usize = 64 * 1024 * 1024;
const MOST_OPENED: usize = 40;

/// Somebody whose projects may be opened, or who is not there now.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Places {
    /// The server told them. Without a line to it nothing is known of any.
    pub up: bool,
    pub computers: Vec<Place>,
    pub asleep: Vec<Asleep>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    pub id: String,
    pub name: String,
    /// Where the server has its page. Changes with the app there.
    pub page: String,
    /// The person opened it from here before, or let it in here.
    #[serde(default)]
    pub known: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Asleep {
    pub id: String,
    pub name: String,
    /// Since when; `None`: it is on, but does not let its projects be opened.
    pub seen: Option<String>,
    #[serde(default)]
    pub known: bool,
}

/// What comes of a connection.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Said {
    /// It asks its person whether this computer may, and shows the same digits.
    Asking(String),
    /// `met`: the digits were compared for it just now.
    Open {
        met: bool,
    },
    Text(String),
    /// What is not the engine's (`{"asking": …}`).
    Door(Value),
    /// Why, in the words of `frontend/src/projects/connection.ts`.
    Closed(String),
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    opened: Vec<String>,
    vouches: Vec<Vouch>,
    /// Computers whose key the person compared, by the digits, when this one was let in there.
    met: HashMap<String, Met>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Met {
    key: String,
    name: String,
}

enum Do {
    Say(String),
    Look(bool),
}

struct Shared {
    dir: PathBuf,
    name: String,
    me: Arc<Me>,
    borrow: Borrow,
    feed: Feed,
    kept: Mutex<Kept>,
    keeper: crate::saved::Keeper,
    open: Mutex<HashMap<u64, mpsc::UnboundedSender<Do>>>,
    next: Mutex<u64>,
    /// The other apps' own files, by address: they never change under one.
    files: Mutex<(usize, HashMap<String, Arc<Vec<u8>>>)>,
    http: reqwest::Client,
}

/// Cheap to clone; clones are the same.
#[derive(Clone)]
pub struct There(Arc<Shared>);

impl There {
    /// `dir` is a folder of its own. `name`: what the other computers are told this one is called.
    pub fn new(dir: &Path, name: String, feed: Feed, borrow: Borrow) -> Self {
        let kept = std::fs::read(dir.join(FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self(Arc::new(Shared {
            dir: dir.to_owned(),
            name,
            me: feed.me(),
            borrow,
            feed,
            kept: Mutex::new(kept),
            keeper: Default::default(),
            open: Mutex::default(),
            next: Mutex::default(),
            files: Mutex::default(),
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(90))
                .build()
                .unwrap_or_default(),
        }))
    }

    /// What the other computers are told this one is called.
    pub fn name(&self) -> &str {
        &self.0.name
    }

    /// Wakes when a computer came or went.
    pub fn changes(&self) -> watch::Receiver<Places> {
        self.0.borrow.places()
    }

    pub fn places(&self) -> Places {
        let mut places = self.0.borrow.places().borrow().clone();
        // It may have been connected to the account after the line was opened.
        if let Some(own) = self.0.feed.known_as() {
            places.computers.retain(|c| c.id != own);
            places.asleep.retain(|c| c.id != own);
        }
        let opened = &lock(&self.0.kept).opened;
        for c in &mut places.computers {
            c.known = opened.contains(&c.id);
        }
        for c in &mut places.asleep {
            c.known = opened.contains(&c.id);
        }
        places
    }

    /// Connects to that computer. What comes of it goes to `to`, `Closed` last, from another
    /// task; the number is for the calls below. `ask`: the person is there and wants in, so the
    /// other computer may ask about this one.
    pub fn open(
        &self,
        computer: &str,
        ask: bool,
        to: impl Fn(Said) + Send + Sync + 'static,
    ) -> u64 {
        let id = {
            let mut next = lock(&self.0.next);
            *next += 1;
            *next
        };
        let (tell, told) = mpsc::unbounded_channel();
        lock(&self.0.open).insert(id, tell);
        let (me, computer) = (self.clone(), computer.to_owned());
        tokio::spawn(async move {
            tracing::debug!(id, ask, "going to another computer");
            let why = me.talk(&computer, ask, told, &to).await;
            tracing::debug!(id, why, "the way to another computer ended");
            lock(&me.0.open).remove(&id);
            to(Said::Closed(why));
        });
        id
    }

    pub fn say(&self, id: u64, text: String) {
        self.tell(id, Do::Say(text));
    }

    /// Whether the person looks at it: then nothing of it is sent to their phone as well.
    pub fn look(&self, id: u64, on: bool) {
        self.tell(id, Do::Look(on));
    }

    pub fn close(&self, id: u64) {
        lock(&self.0.open).remove(&id);
    }

    /// Those of a page that is gone.
    pub fn close_all(&self) {
        lock(&self.0.open).clear();
    }

    fn tell(&self, id: u64, what: Do) {
        if let Some(to) = lock(&self.0.open).get(&id) {
            let _ = to.send(what);
        }
    }

    /// The person's yes, or no, to a device that asks at that computer: said over connection
    /// `id`, signed by this one. `device` is whom the question was about.
    pub fn answer(&self, id: u64, question: &str, device: &str, yes: bool) {
        let mut answer = json!({ "id": question, "yes": yes });
        if yes {
            answer["vouch"] = json!(self.0.me.vouch(device));
        }
        self.say(id, json!({ "door": { "answer": answer } }).to_string());
    }

    fn met(&self, computer: &str) -> Option<(Key, String)> {
        let met = lock(&self.0.kept).met.get(computer).cloned()?;
        Some((Key::read(&met.key)?, met.name))
    }

    /// Is it a computer that let this one in, and could be let in here in turn?
    pub fn may_let_back(&self, computer: &str) -> bool {
        self.0.feed.known_as().is_some()
            && self.met(computer).is_some_and(|(key, _)| {
                let here = self.0.feed.status().projects;
                !here.on || !here.devices.iter().any(|d| d.id == key.id)
            })
    }

    pub fn let_back(&self, computer: &str) {
        let met = self.met(computer);
        if let Some((key, name)) = met.filter(|_| self.0.feed.known_as().is_some()) {
            self.0.feed.let_in(&key, &name);
        }
    }

    /// The person signed out, or changed servers: what was open is not theirs any more.
    pub fn forget(&self) {
        self.close_all();
        *lock(&self.0.kept) = Kept::default();
        self.keep();
    }

    fn keep(&self) {
        self.0.keeper.keep(&self.0.dir, FILE, || {
            serde_json::to_vec_pretty(&*lock(&self.0.kept)).unwrap_or_default()
        });
    }

    fn let_in(&self, computer: &str, words: Vec<Vouch>) {
        {
            let mut kept = lock(&self.0.kept);
            kept.opened.retain(|c| c != computer);
            kept.opened.insert(0, computer.to_owned());
            kept.opened.truncate(MOST_OPENED);
            trust::gather(&mut kept.vouches, words);
        }
        self.keep();
        self.0.borrow.places_again();
    }

    /// One connection, to its end. Answers why it ended.
    async fn talk(
        &self,
        computer: &str,
        ask: bool,
        mut told: mpsc::UnboundedReceiver<Do>,
        to: &(impl Fn(Said) + Send + Sync),
    ) -> String {
        let lost = || "lost".to_owned();
        let Some((server, ticket)) = self.0.borrow.ticket().await else {
            return lost();
        };
        let address = format!(
            "{}/api/computer-models/projects/ws",
            server.replacen("http", "ws", 1)
        );
        let dialling = tokio::time::timeout(DIAL_LIMIT, tokio_tungstenite::connect_async(address));
        let ws = match dialling.await {
            Ok(Ok((ws, _))) => ws,
            _ => return lost(),
        };
        let (mut send, mut receive) = ws.split();
        let first = json!({ "ticket": ticket, "computer": computer });
        if send.send(Message::text(first.to_string())).await.is_err() {
            return lost();
        }
        let mut meet = Meet {
            me: self.0.me.clone(),
            computer,
            name: &self.0.name,
            ask,
            vouches: lock(&self.0.kept).vouches.clone(),
            challenge: String::new(),
            nonce: trust::nonce(),
            theirs: None,
            host: String::new(),
            asked: false,
        };
        let mut open = false;
        let mut whole = String::new();
        let mut heard = Instant::now();
        let mut ping = tokio::time::interval(PING);
        loop {
            let mut out: Vec<Value> = Vec::new();
            tokio::select! {
                m = receive.next() => {
                    heard = Instant::now();
                    let text = match m {
                        Some(Ok(Message::Text(t))) => t,
                        Some(Ok(Message::Close(why))) => return closed(why.map_or(0, |w| u16::from(w.code))),
                        Some(Ok(_)) => continue,
                        Some(Err(_)) | None => return lost(),
                    };
                    let msg: Value = serde_json::from_str(&text).unwrap_or_default();
                    match msg["t"].as_str() {
                        Some("close") => return msg["why"].as_str().unwrap_or("ended").to_owned(),
                        Some("data") => {
                            whole.push_str(msg["s"].as_str().unwrap_or_default());
                            if whole.len() > MOST_IN {
                                return "slow".into();
                            }
                            if msg["more"] == true {
                                continue;
                            }
                            let said = std::mem::take(&mut whole);
                            if open {
                                match said.starts_with("{\"door\":") {
                                    true => to(Said::Door(serde_json::from_str::<Value>(&said).unwrap_or_default()["door"].take())),
                                    false => to(Said::Text(said)),
                                }
                                continue;
                            }
                            match meet.heard(&said) {
                                Next::Say(s) => out.extend(data(&s)),
                                Next::Show(code) => to(Said::Asking(code)),
                                Next::Open(words) => {
                                    tracing::debug!(asked = meet.asked, "let in at another computer");
                                    open = true;
                                    self.let_in(computer, words);
                                    if let (true, Some(key)) = (meet.asked, meet.key()) {
                                        let met = Met { key: key.text, name: meet.host.clone() };
                                        lock(&self.0.kept).met.insert(computer.to_owned(), met);
                                        self.keep();
                                    }
                                    to(Said::Open { met: meet.asked });
                                }
                                Next::End(why) => return why.into(),
                            }
                        }
                        _ => {}
                    }
                }
                what = told.recv() => match what {
                    None => {
                        let _ = tokio::time::timeout(Duration::from_secs(2), send.close()).await;
                        return "ended".into();
                    }
                    Some(Do::Say(s)) if open => out.extend(data(&s)),
                    Some(Do::Say(_)) => {}
                    Some(Do::Look(on)) => out.push(json!({ "t": "seen", "on": on })),
                },
                _ = ping.tick() => {
                    if heard.elapsed() > SILENT {
                        return lost();
                    }
                    out.push(json!({ "t": "ping" }));
                }
            }
            for msg in out {
                if send.send(Message::text(msg.to_string())).await.is_err() {
                    return lost();
                }
            }
        }
    }

    /// A file of the app on that computer, for its page to be shown in a frame here. `None`:
    /// there is no such file now.
    pub async fn file(&self, computer: &str, path: &str) -> Option<Arc<Vec<u8>>> {
        if !plain(path) {
            return None;
        }
        let page = self
            .places()
            .computers
            .into_iter()
            .find(|c| c.id == computer && c.known)?
            .page;
        let base = page
            .strip_suffix("away.html")
            .filter(|b| b.starts_with("/api/computer-models/ui/"))?;
        let at = format!("{}{base}{path}", self.0.borrow.server()?);
        if let Some(kept) = lock(&self.0.files).1.get(&at) {
            return Some(kept.clone());
        }
        let mut got = self.0.http.get(&at).send().await.ok()?;
        if !got.status().is_success() {
            return None;
        }
        let zipped = got
            .headers()
            .get("content-encoding")
            .is_some_and(|e| e == "gzip");
        let mut body = Vec::new();
        while let Some(chunk) = got.chunk().await.ok()? {
            body.extend_from_slice(&chunk);
            if body.len() as u64 > MOST_FILE {
                return None;
            }
        }
        if zipped {
            let mut plain = Vec::new();
            let mut unzip = flate2::read::GzDecoder::new(&body[..]).take(MOST_FILE + 1);
            unzip.read_to_end(&mut plain).ok()?;
            if plain.len() as u64 > MOST_FILE {
                return None;
            }
            body = plain;
        }
        let body = Arc::new(body);
        let mut files = lock(&self.0.files);
        if files.0 + body.len() > MOST_KEPT {
            *files = Default::default();
        }
        files.0 += body.len();
        files.1.insert(at, body.clone());
        Some(body)
    }
}

fn plain(path: &str) -> bool {
    let name = path.strip_prefix("assets/").unwrap_or_default();
    path == "away.html"
        || (!name.is_empty()
            && !name.starts_with('.')
            && name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)))
}

fn closed(code: u16) -> String {
    match code {
        4401 | 4403 => "signed_out",
        4404 => "offline",
        4429 => "busy",
        _ => "lost",
    }
    .into()
}

fn data(whole: &str) -> Vec<Value> {
    let pieces = crate::line::cut(whole, PIECE);
    let last = pieces.len() - 1;
    let piece = |(i, s): (usize, &str)| match i < last {
        true => json!({ "t": "data", "s": s, "more": true }),
        false => json!({ "t": "data", "s": s }),
    };
    pieces.into_iter().enumerate().map(piece).collect()
}

/// The first words of a connection, from this side.
struct Meet<'a> {
    me: Arc<Me>,
    computer: &'a str,
    name: &'a str,
    ask: bool,
    vouches: Vec<Vouch>,
    challenge: String,
    nonce: String,
    /// The other computer's key and number.
    theirs: Option<(Key, String)>,
    /// What it calls itself.
    host: String,
    asked: bool,
}

enum Next {
    Say(String),
    Show(String),
    Open(Vec<Vouch>),
    End(&'static str),
}

impl Meet<'_> {
    fn key(&self) -> Option<Key> {
        self.theirs.as_ref().map(|t| t.0.clone())
    }

    fn heard(&mut self, said: &str) -> Next {
        let said: Value = serde_json::from_str(said).unwrap_or_default();
        let word = |k: &str| said[k].as_str();
        if let Some(challenge) = word("challenge").filter(|_| self.challenge.is_empty()) {
            if said["v"].as_u64().unwrap_or(1) < 2 {
                // An older app there: it asks about this computer without being told that nobody
                // wants to be asked, and with digits that are worth less.
                return Next::End("old");
            }
            self.challenge = challenge.to_owned();
            let name = word("name").unwrap_or_default();
            self.host = name.chars().filter(|c| !c.is_control()).take(60).collect();
            let commit = trust::commitment(&self.me.key.text, &self.nonce);
            return Next::Say(json!({ "commit": commit }).to_string());
        }
        if let (Some(nonce), Some(key), None) = (word("nonce"), word("key"), &self.theirs) {
            let Some(key) = Key::read(key).filter(|_| !self.challenge.is_empty()) else {
                return Next::End("proof");
            };
            self.theirs = Some((key, nonce.to_owned()));
            let words = trust::device_words(self.computer, &self.challenge);
            return Next::Say(
                json!({
                    "key": self.me.key.text,
                    "sig": self.me.sign(&words),
                    "nonce": self.nonce,
                    "name": self.name,
                    "app": true,
                    "door": true,
                    "quiet": !self.ask,
                    "vouches": self.vouches,
                })
                .to_string(),
            );
        }
        let Some((key, nonce)) = &self.theirs else {
            return Next::End("proof");
        };
        match word("state") {
            Some("asking") => {
                self.asked = true;
                let keys = [self.me.key.text.as_str(), key.text.as_str()];
                Next::Show(trust::code(keys, [&self.nonce, nonce]))
            }
            Some("open") => {
                let words = trust::host_words(self.computer, &self.nonce, nonce);
                if !key.signed(&words, word("sig").unwrap_or_default()) {
                    return Next::End("proof");
                }
                Next::Open(serde_json::from_value(said["vouches"].clone()).unwrap_or_default())
            }
            _ => Next::End("proof"),
        }
    }
}
