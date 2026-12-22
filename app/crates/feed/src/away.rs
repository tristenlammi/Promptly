//! Projects on this computer, opened from the person's Promptly on another device.
//!
//! The server only passes on what the page there and this computer say to each other. Who may
//! open them is decided here:
//!
//! * the person turned it on, at this computer;
//! * each device is allowed once, at this computer. A device makes a key pair it cannot give
//!   away, shows its public key and signs this computer's challenge with it. A Promptly
//!   password is not enough to open anything.
//!
//! What an allowed device may then do is the engine's to say (`pp_engine::away`).

use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::{mpsc, oneshot, Semaphore};

use crate::{lock, Inner};

/// What the app hands over: the engine as somebody away sees it, and the app's own pages.
pub trait Projects: Send + Sync {
    /// A new connection: requests in, answers and events out.
    fn connect(&self) -> (mpsc::Sender<String>, mpsc::Receiver<String>);
    /// One of the app's own files, by its path under the UI's folder.
    fn file(&self, path: &str) -> Option<Vec<u8>>;
    /// Changes when the app's files do.
    fn build(&self) -> String;
}

/// Something for the person, where they are.
#[derive(Debug, Clone)]
pub struct News {
    /// `needs_you`, `finished` or `failed`.
    pub kind: &'static str,
    pub thread_id: String,
    pub title: String,
    pub project: String,
}

/// A short name for the version of the app's files, made from the page that names them all.
pub fn build_of(page: &[u8]) -> String {
    hex(&Sha256::digest(page)[..12])
}

/// What is remembered of this.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SavedAway {
    pub on: bool,
    pub devices: Vec<Device>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Device {
    /// Made from its key.
    pub id: String,
    pub name: String,
    /// Its public key.
    pub key: String,
    /// Seconds since 1970: when it was allowed, and last used.
    pub allowed: u64,
    pub used: u64,
}

/// What the settings show.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Away {
    pub on: bool,
    pub devices: Vec<Shown>,
    pub asking: Option<Asking>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Shown {
    pub id: String,
    pub name: String,
    pub allowed: u64,
    pub used: u64,
}

/// A device that waits for the person's yes. It shows the same code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Asking {
    pub id: String,
    pub name: String,
    pub code: String,
}

/// The one question there can be at a time.
pub(crate) struct Ask {
    asking: Asking,
    answer: oneshot::Sender<bool>,
}

/// What is true now.
#[derive(Default)]
pub(crate) struct Live {
    pub projects: Option<Arc<dyn Projects>>,
    pub ask: Option<Ask>,
    /// After a no, nobody new may ask until then.
    pub quiet: Option<Instant>,
    /// Questions since the last yes that ended without an answer.
    pub unanswered: u32,
}

const PROVE_LIMIT: Duration = Duration::from_secs(20);
const ASK_LIMIT: Duration = Duration::from_secs(5 * 60);
const QUIET: Duration = Duration::from_secs(10 * 60);
/// So many questions without an answer count as a no: nobody is here, or somebody pesters.
const MOST_UNANSWERED: u32 = 3;
const MOST_DEVICES: usize = 20;
/// A device not used for this long has to be allowed again.
const FORGET_AFTER: u64 = 90 * 24 * 60 * 60;
/// The server takes frames of 512 KB. JSON inside JSON at most doubles.
const PIECE: usize = 200 * 1024;
const MOST_IN: usize = 16 * 1024 * 1024;

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

impl Inner {
    /// Is it on, and is there something to open?
    pub(crate) fn away_message(&self) -> Value {
        let on = lock(&self.saved).away.on;
        match lock(&self.live).projects.as_ref().filter(|_| on) {
            Some(p) => json!({ "t": "projects", "on": true, "build": p.build() }),
            None => json!({ "t": "projects", "on": false }),
        }
    }

    pub(crate) fn away_shown(&self) -> Away {
        let saved = lock(&self.saved).away.clone();
        Away {
            on: saved.on,
            devices: saved
                .devices
                .into_iter()
                .map(|d| Shown {
                    id: d.id,
                    name: d.name,
                    allowed: d.allowed,
                    used: d.used,
                })
                .collect(),
            asking: lock(&self.live).ask.as_ref().map(|a| a.asking.clone()),
        }
    }

    pub(crate) fn away_on(&self, on: bool) {
        lock(&self.saved).away.on = on;
        // Turning it on is the person saying that they are about to.
        let mut live = lock(&self.live);
        live.quiet = None;
        live.unanswered = 0;
        drop(live);
    }

    /// The person's answer to the device that asks. An answer to another one is none.
    pub(crate) fn away_answer(&self, id: &str, yes: bool) {
        let mut live = lock(&self.live);
        if live.ask.as_ref().is_some_and(|a| a.asking.id == id) {
            if let Some(ask) = live.ask.take() {
                let _ = ask.answer.send(yes);
            }
            if !yes {
                live.quiet = Some(Instant::now() + QUIET);
            }
        }
    }

    pub(crate) fn away_remove(&self, id: &str) {
        lock(&self.saved).away.devices.retain(|d| d.id != id);
    }

    fn may(&self, device: &str) -> bool {
        let away = &lock(&self.saved).away;
        away.on && away.devices.iter().any(|d| d.id == device)
    }

    /// Notes that it was used, if it is one of those allowed.
    fn known(&self, device: &str) -> bool {
        {
            let mut saved = lock(&self.saved);
            let now = now();
            saved
                .away
                .devices
                .retain(|d| now.saturating_sub(d.used) < FORGET_AFTER);
            let Some(d) = saved.away.devices.iter_mut().find(|d| d.id == device) else {
                return false;
            };
            d.used = now;
        }
        self.keep();
        true
    }

    fn allow(&self, proof: &Proof) {
        {
            let devices = &mut lock(&self.saved).away.devices;
            devices.retain(|d| d.id != proof.id);
            if devices.len() >= MOST_DEVICES {
                if let Some(oldest) = (0..devices.len()).min_by_key(|&i| devices[i].used) {
                    devices.remove(oldest);
                }
            }
            devices.push(Device {
                id: proof.id.clone(),
                name: proof.name.clone(),
                key: proof.key.clone(),
                allowed: now(),
                used: now(),
            });
        }
        self.keep();
        self.set(|_| {});
    }
}

/// A device's word that it holds the key it shows.
struct Proof {
    id: String,
    key: String,
    name: String,
}

/// What a device signs: for this computer, now, and for nothing else.
fn signed_words(computer: &str, challenge: &str) -> String {
    format!("promptly-projects:v1:{computer}:{challenge}")
}

fn read_proof(said: &str, computer: &str, challenge: &str) -> Option<Proof> {
    let said: Value = serde_json::from_str(said).ok()?;
    let key = BASE64.decode(said["key"].as_str()?).ok()?;
    let sig = Signature::from_slice(&BASE64.decode(said["sig"].as_str()?).ok()?).ok()?;
    let holder = VerifyingKey::from_sec1_bytes(&key).ok()?;
    holder
        .verify(signed_words(computer, challenge).as_bytes(), &sig)
        .ok()?;
    let name = said["name"].as_str().unwrap_or_default();
    let name: String = name.chars().filter(|c| !c.is_control()).take(60).collect();
    // One key, one id: however the key was written.
    let whole = holder.to_encoded_point(false);
    Some(Proof {
        id: hex(&Sha256::digest(whole.as_bytes())[..12]),
        key: BASE64.encode(whole.as_bytes()),
        name: match name.trim() {
            "" => "A device".into(),
            n => n.to_owned(),
        },
    })
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Six digits of this device and this moment. The device works them out for itself, so the two
/// are the same only when the key that asks here is the one it holds.
fn code(proof: &Proof, challenge: &str) -> String {
    let d = Sha256::digest(format!("{}{challenge}", proof.key));
    let n = u32::from_be_bytes([d[0], d[1], d[2], d[3]]) % 1_000_000;
    format!("{:03} {:03}", n / 1000, n % 1000)
}

/// The two ends of one page's connection.
pub(crate) struct Pipe {
    pub id: String,
    pub out: mpsc::Sender<Value>,
    pub into: mpsc::Receiver<Value>,
}

impl Pipe {
    /// The next whole message; `None` when the page is gone or says too much.
    async fn hear(&mut self) -> Option<String> {
        let mut whole = String::new();
        loop {
            let piece = self.into.recv().await?;
            whole.push_str(piece["s"].as_str()?);
            if whole.len() > MOST_IN {
                return None;
            }
            if piece["more"] != true {
                return Some(whole);
            }
        }
    }

    async fn say(&self, whole: &str) -> Option<()> {
        say(&self.out, &self.id, whole).await
    }

    async fn close(&self, why: &str) {
        let end = json!({ "t": "close", "id": self.id, "why": why });
        let _ = self.out.send(end).await;
    }
}

async fn say(out: &mpsc::Sender<Value>, id: &str, whole: &str) -> Option<()> {
    let pieces = crate::line::cut(whole, PIECE);
    let last = pieces.len() - 1;
    for (i, s) in pieces.into_iter().enumerate() {
        let mut msg = json!({ "t": "data", "id": id, "s": s });
        if i < last {
            msg["more"] = true.into();
        }
        out.send(msg).await.ok()?;
    }
    Some(())
}

/// One page's connection, from the proof to its end.
pub(crate) async fn page(inner: Arc<Inner>, computer: String, mut pipe: Pipe) {
    let why = talk(&inner, &computer, &mut pipe).await;
    // A page that is gone already is not told; one that was let go for saying too much is.
    pipe.close(why.unwrap_or("ended")).await;
}

/// Answers why this end ended it, when it did.
async fn talk(inner: &Arc<Inner>, computer: &str, pipe: &mut Pipe) -> Option<&'static str> {
    let projects = lock(&inner.live).projects.clone();
    let Some(projects) = projects.filter(|_| lock(&inner.saved).away.on) else {
        return Some("off");
    };
    let challenge = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let hello = json!({ "challenge": challenge, "name": inner.name });
    pipe.say(&hello.to_string()).await?;
    let Ok(said) = tokio::time::timeout(PROVE_LIMIT, pipe.hear()).await else {
        return Some("proof");
    };
    let Some(proof) = read_proof(&said?, computer, &challenge) else {
        return Some("proof");
    };
    if !inner.known(&proof.id) {
        if let Err(why) = ask(inner, &proof, code(&proof, &challenge), pipe).await {
            return why;
        }
        inner.allow(&proof);
        tracing::info!("a device was allowed to open projects from away");
    }
    pipe.say(&json!({ "state": "open" }).to_string()).await?;

    let (to, mut from) = projects.connect();
    let mut changes = inner.status.subscribe();
    let (out, id) = (pipe.out.clone(), pipe.id.clone());
    // Each way on its own, so that a slow page does not hold up what it says.
    let down = async {
        while let Some(said) = from.recv().await {
            if say(&out, &id, &said).await.is_none() {
                return None;
            }
        }
        // The engine let it go: the page connects anew and asks again for what it shows.
        Some("again")
    };
    let up = async {
        while let Some(asked) = pipe.hear().await {
            if to.send(asked).await.is_err() {
                return Some("again");
            }
        }
        None
    };
    let taken_back = async {
        loop {
            if !inner.may(&proof.id) {
                return Some("removed");
            }
            if changes.changed().await.is_err() {
                return Some("off");
            }
        }
    };
    tokio::select! {
        why = down => why,
        why = up => why,
        why = taken_back => why,
    }
}

/// Asks the person at this computer. `Err` with why it is no, or nothing when the device left.
async fn ask(
    inner: &Arc<Inner>,
    proof: &Proof,
    code: String,
    pipe: &mut Pipe,
) -> Result<(), Option<&'static str>> {
    let (answer, answered) = oneshot::channel();
    // Its own id: the answer is to this question, not to the next one of the same device.
    let id = uuid::Uuid::new_v4().simple().to_string();
    {
        let mut live = lock(&inner.live);
        if live.ask.is_some() || live.quiet.is_some_and(|q| q > Instant::now()) {
            return Err(Some("later"));
        }
        live.ask = Some(Ask {
            asking: Asking {
                id: id.clone(),
                name: proof.name.clone(),
                code: code.clone(),
            },
            answer,
        });
    }
    let _done = Withdraw(inner.clone(), id);
    inner.set(|_| {});
    let waiting = json!({ "state": "asking", "code": code });
    pipe.say(&waiting.to_string()).await.ok_or(None)?;
    tokio::select! {
        yes = answered => match yes {
            Ok(true) if lock(&inner.saved).away.on => Ok(()),
            _ => Err(Some("denied")),
        },
        // It says nothing while it waits; hearing the end of it means that it left.
        _ = pipe.hear() => Err(None),
        () = tokio::time::sleep(ASK_LIMIT) => Err(Some("denied")),
    }
}

/// Takes the question away when nobody waits for its answer any more.
struct Withdraw(Arc<Inner>, String);

impl Drop for Withdraw {
    fn drop(&mut self) {
        {
            let mut live = lock(&self.0.live);
            if live.ask.as_ref().is_some_and(|a| a.asking.id == self.1) {
                live.ask = None;
                live.unanswered += 1;
                if live.unanswered >= MOST_UNANSWERED {
                    live.unanswered = 0;
                    live.quiet = Some(Instant::now() + QUIET);
                }
            }
        }
        self.0.set(|_| {});
    }
}

/// Only the page made for this and what it loads.
fn may_be_read(path: &str) -> bool {
    let name = path.strip_prefix("assets/").unwrap_or_default();
    path == "away.html"
        || (!name.is_empty()
            && !name.starts_with('.')
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')))
}

/// One of the app's own files, for the server to show the page with. A few at a time: a file is
/// held in memory until the line has taken it.
pub(crate) async fn file(
    inner: Arc<Inner>,
    id: String,
    path: String,
    out: mpsc::Sender<Value>,
    turn: Arc<Semaphore>,
) {
    let Ok(_turn) = turn.acquire().await else {
        return;
    };
    let projects = lock(&inner.live).projects.clone();
    let on = lock(&inner.saved).away.on;
    let body = match projects {
        Some(p) if on && may_be_read(&path) => tokio::task::spawn_blocking(move || {
            use std::io::Write;
            let mut zip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
            zip.write_all(&p.file(&path)?).ok()?;
            Some(BASE64.encode(zip.finish().ok()?))
        })
        .await
        .ok()
        .flatten(),
        _ => None,
    };
    let Some(body) = body else {
        let _ = out
            .send(json!({ "t": "file", "id": id, "ok": false }))
            .await;
        return;
    };
    let pieces = crate::line::cut(&body, 2 * PIECE);
    let last = pieces.len() - 1;
    for (i, s) in pieces.into_iter().enumerate() {
        let msg = json!({ "t": "file", "id": id, "ok": true, "s": s, "more": i < last });
        if out.send(msg).await.is_err() {
            return;
        }
    }
}

pub(crate) fn news(n: &News) -> Value {
    json!({ "t": "news", "kind": n.kind, "title": n.title, "project": n.project, "thread": n.thread_id })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same key and words as in `frontend/src/projects/projects.test.ts`.
    #[test]
    fn the_code_is_the_one_the_device_works_out() {
        let proof = Proof {
            id: String::new(),
            key: "KEY".into(),
            name: String::new(),
        };
        assert_eq!(code(&proof, "abc"), "140 800");
    }

    #[test]
    fn only_the_apps_own_files() {
        for yes in ["away.html", "assets/index-B_1a.js", "assets/x.woff2"] {
            assert!(may_be_read(yes), "{yes}");
        }
        for no in [
            "",
            "index.html",
            "assets/",
            "assets/..",
            "assets/../x",
            "assets/a/b",
            "/away.html",
            "assets\\x",
        ] {
            assert!(!may_be_read(no), "{no}");
        }
    }
}
