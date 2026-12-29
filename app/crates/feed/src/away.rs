//! Projects on this computer, opened from the person's Promptly on another device.
//!
//! The server only passes on what the page there and this computer say to each other. Who may
//! open them is decided here:
//!
//! * the person turned it on, at this computer;
//! * each device is allowed once: at this computer, on a device this computer let in before, or
//!   by the word of one ([`crate::trust`]). A device makes a key pair it cannot give away,
//!   shows its public key and signs this computer's challenge with it. A Promptly password is
//!   not enough to open anything.
//!
//! What an allowed device may then do is the engine's to say (`pp_engine::away`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::{mpsc, oneshot, Semaphore};

use crate::trust::{self, hex, now, Key, Vouch};
use crate::{lock, Inner, Tell};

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
    /// `needs_you`, `answered` (that no longer waits), `finished` or `failed`.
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
    /// The ids of those the person took off the list. Nobody's word brings one of them back,
    /// only the person's own yes to it.
    pub removed: Vec<String>,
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
    /// The id of the device's key: what a yes from elsewhere vouches for.
    device: String,
    answer: oneshot::Sender<Yes>,
}

/// The person's answer, and the word of the device it was given on.
struct Yes(bool, Option<Vouch>);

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
const MOST_REMOVED: usize = 200;
/// A yes given elsewhere is one to this question, not to one of last week.
const YES_FOR: u64 = 15 * 60;
/// A device not used for this long has to be allowed again.
const FORGET_AFTER: u64 = 90 * 24 * 60 * 60;
/// The server takes frames of 512 KB. JSON inside JSON at most doubles.
const PIECE: usize = 200 * 1024;
const MOST_IN: usize = 16 * 1024 * 1024;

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
        self.answered(id, yes, None);
    }

    /// The same, given on a device that is let in: its yes has to be signed.
    fn answered_from(&self, by: &Key, said: &Value) {
        let Some(id) = said["id"].as_str() else {
            return;
        };
        if said["yes"] != true {
            return self.answered(id, false, None);
        }
        let device = (lock(&self.live).ask.as_ref())
            .filter(|a| a.asking.id == id)
            .map(|a| a.device.clone());
        let vouch: Option<Vouch> = serde_json::from_value(said["vouch"].clone()).ok();
        if let (Some(device), Some(vouch)) = (device, vouch) {
            if vouch.holds(by, &device, YES_FOR) {
                self.answered(id, true, Some(vouch));
            }
        }
    }

    fn answered(&self, id: &str, yes: bool, vouch: Option<Vouch>) {
        let mut live = lock(&self.live);
        if live.ask.as_ref().is_some_and(|a| a.asking.id == id) {
            if let Some(ask) = live.ask.take() {
                let _ = ask.answer.send(Yes(yes, vouch));
            }
            if !yes {
                live.quiet = Some(Instant::now() + QUIET);
            }
        }
    }

    pub(crate) fn away_remove(&self, id: &str) {
        let away = &mut lock(&self.saved).away;
        away.devices.retain(|d| d.id != id);
        if !away.removed.iter().any(|r| r == id) {
            away.removed.push(id.to_owned());
        }
        if away.removed.len() > MOST_REMOVED {
            away.removed.remove(0);
        }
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

    /// Does a device that was let in here vouch for this one?
    fn vouched(&self, device: &str, vouches: &[Vouch]) -> bool {
        let away = &lock(&self.saved).away;
        let now = now();
        !away.removed.iter().any(|r| r == device)
            && vouches.iter().any(|v| {
                (away.devices.iter())
                    .filter(|d| d.id == v.by && now.saturating_sub(d.used) < FORGET_AFTER)
                    .filter_map(|d| Key::read(&d.key))
                    .any(|by| v.holds(&by, device, trust::VOUCH_FOR))
            })
    }

    pub(crate) fn allow(&self, key: &Key, name: &str) {
        {
            let away = &mut lock(&self.saved).away;
            away.removed.retain(|r| *r != key.id);
            let devices = &mut away.devices;
            devices.retain(|d| d.id != key.id);
            if devices.len() >= MOST_DEVICES {
                if let Some(oldest) = (0..devices.len()).min_by_key(|&i| devices[i].used) {
                    devices.remove(oldest);
                }
            }
            devices.push(Device {
                id: key.id.clone(),
                name: name.to_owned(),
                key: key.text.clone(),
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
    key: Key,
    name: String,
    /// The number it had committed to; `None`: an older page, which commits to nothing.
    nonce: Option<String>,
    /// It only looks whether it may: nobody is asked.
    quiet: bool,
    /// It can show the person the question of another device.
    door: bool,
    vouches: Vec<Vouch>,
}

/// This side of the first words.
struct Meeting {
    challenge: String,
    nonce: String,
    /// What the device committed to.
    commit: Option<String>,
}

fn read_proof(said: &Value, computer: &str, met: &Meeting) -> Option<Proof> {
    let key = Key::read(said["key"].as_str()?)?;
    let words = trust::device_words(computer, &met.challenge);
    if !key.signed(&words, said["sig"].as_str()?) {
        return None;
    }
    let nonce = match &met.commit {
        Some(commit) => {
            let nonce = said["nonce"].as_str()?;
            if trust::commitment(&key.text, nonce) != *commit {
                return None;
            }
            Some(nonce.to_owned())
        }
        None => None,
    };
    let name = said["name"].as_str().unwrap_or_default();
    let name: String = name.chars().filter(|c| !c.is_control()).take(60).collect();
    let mut vouches: Vec<Vouch> =
        serde_json::from_value(said["vouches"].clone()).unwrap_or_default();
    vouches.truncate(trust::MOST_VOUCHES);
    Some(Proof {
        key,
        name: match name.trim() {
            "" => "A device".into(),
            n => n.to_owned(),
        },
        nonce,
        quiet: said["quiet"] == true,
        door: said["door"] == true,
        vouches,
    })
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
    let mut met = Meeting {
        challenge: trust::nonce(),
        nonce: trust::nonce(),
        commit: None,
    };
    let hello = json!({ "challenge": met.challenge, "name": inner.name, "v": 2 });
    pipe.say(&hello.to_string()).await?;
    let mut said = match heard_soon(pipe).await {
        Ok(said) => said?,
        Err(why) => return Some(why),
    };
    if let Some(commit) = said["commit"].as_str() {
        met.commit = Some(commit.to_owned());
        let ours = json!({ "nonce": met.nonce, "key": inner.me.key.text });
        pipe.say(&ours.to_string()).await?;
        said = match heard_soon(pipe).await {
            Ok(said) => said?,
            Err(why) => return Some(why),
        };
    }
    let Some(proof) = read_proof(&said, computer, &met) else {
        return Some("proof");
    };
    let device = proof.key.id.clone();
    let mut words = Vec::new();
    if !inner.known(&device) {
        if inner.vouched(&device, &proof.vouches) {
            tracing::info!("a device another one vouches for was let in");
        } else if proof.quiet {
            return Some("unknown");
        } else if let Some(nonce) = &proof.nonce {
            let keys = [proof.key.text.as_str(), &inner.me.key.text];
            let code = trust::code(keys, [nonce, &met.nonce]);
            match ask(inner, &proof, code, pipe).await {
                Ok(vouch) => words.extend(vouch),
                Err(why) => return why,
            }
            tracing::info!("a device was allowed to open projects from away");
        } else {
            // Digits it could show would be worth nothing.
            return Some("proof");
        }
        inner.allow(&proof.key, &proof.name);
    }
    let mut open = json!({ "state": "open" });
    if let Some(nonce) = &proof.nonce {
        words.push(inner.me.vouch(&device));
        open["vouches"] = json!(words);
        let ours = trust::host_words(computer, nonce, &met.nonce);
        open["sig"] = inner.me.sign(&ours).into();
    }
    pipe.say(&open.to_string()).await?;

    let (to, mut from) = projects.connect();
    let mut changes = inner.status.subscribe();
    let (out, id) = (pipe.out.clone(), pipe.id.clone());
    let (pipe_out, pipe_id) = (out.clone(), id.clone());
    // Each way on its own, so that a slow page does not hold up what it says.
    let listing = AtomicBool::new(false);
    let down = async {
        while let Some(said) = from.recv().await {
            if listing.load(Ordering::Relaxed) && !for_the_list(&said) {
                continue;
            }
            if say(&out, &id, &said).await.is_none() {
                return None;
            }
        }
        // The engine let it go: the page connects anew and asks again for what it shows.
        Some("again")
    };
    let up = async {
        while let Some(asked) = pipe.hear().await {
            // Meant for this and not for the engine, whose requests never begin like it.
            if proof.door && asked.starts_with(DOOR) {
                let said: Value = serde_json::from_str(&asked).unwrap_or_default();
                if said["door"]["only"] == "list" {
                    listing.store(true, Ordering::Relaxed);
                    continue;
                }
                inner.answered_from(&proof.key, &said["door"]["answer"]);
                inner.set(|_| {});
                continue;
            }
            if to.send(asked).await.is_err() {
                return Some("again");
            }
        }
        None
    };
    let taken_back = async {
        loop {
            if !inner.may(&device) {
                return Some("removed");
            }
            if changes.changed().await.is_err() {
                return Some("off");
            }
        }
    };
    // Who waits for a yes is shown on this device too, if it can.
    let (out, id) = (pipe_out.clone(), pipe_id);
    let mut asks = inner.status.subscribe();
    let door = async {
        let mut told = None;
        loop {
            let now = lock(&inner.live).ask.as_ref().map(|a| {
                json!({ "id": a.asking.id, "name": a.asking.name, "code": a.asking.code, "device": a.device })
            });
            if proof.door && now != told {
                let msg = json!({ "door": { "asking": now } });
                if say(&out, &id, &msg.to_string()).await.is_none() {
                    return None;
                }
                told = now;
            }
            if asks.changed().await.is_err() {
                return Some("off");
            }
        }
    };
    tokio::select! {
        why = down => why,
        why = door => why,
        why = up => why,
        why = taken_back => why,
    }
}

/// How what is not for the engine begins.
const DOOR: &str = "{\"door\":";

/// What a list of the projects shows. Every word the agents say would be sent for nothing, over
/// a phone's connection at that.
const LISTED: [&str; 5] = [
    "thread.updated",
    "thread.deleted",
    "thread.turn",
    "projects.changed",
    "settings.changed",
];

fn for_the_list(said: &str) -> bool {
    match said.strip_prefix("{\"event\":\"") {
        Some(rest) => LISTED
            .iter()
            .any(|e| rest.strip_prefix(e).is_some_and(|r| r.starts_with('"'))),
        None => true,
    }
}

/// The device's next words. `Err`: it says nothing for too long.
async fn heard_soon(pipe: &mut Pipe) -> Result<Option<Value>, &'static str> {
    match tokio::time::timeout(PROVE_LIMIT, pipe.hear()).await {
        Ok(said) => Ok(said.map(|s| serde_json::from_str(&s).unwrap_or_default())),
        Err(_) => Err("proof"),
    }
}

/// Asks the person, at this computer and on the devices it knows. `Ok` with the word of the
/// one it was said yes on, if it was not here. `Err` with why it is no, or nothing when the device left.
async fn ask(
    inner: &Arc<Inner>,
    proof: &Proof,
    code: String,
    pipe: &mut Pipe,
) -> Result<Option<Vouch>, Option<&'static str>> {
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
            device: proof.key.id.clone(),
            answer,
        });
    }
    let _done = Withdraw(inner.clone(), id);
    inner.set(|_| {});
    // Without a device to say it on, a message elsewhere would only be a riddle.
    if !lock(&inner.saved).away.devices.is_empty() {
        inner.tell(Tell::Asks(proof.name.clone()));
    }
    let waiting = json!({ "state": "asking", "code": code });
    pipe.say(&waiting.to_string()).await.ok_or(None)?;
    tokio::select! {
        yes = answered => match yes {
            Ok(Yes(true, vouch)) if lock(&inner.saved).away.on => Ok(vouch),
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
