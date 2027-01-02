//! Booking an appointment on this computer, for the person's own Promptly account.
//!
//! The server says one step at a time ("open this page", "press number 4"), and the app does it
//! in a browser of its own that has nothing of the person's (`shell: web/booking`). What a step
//! may be, and at which buttons it stops, is the app's to say, not the server's. Here is what
//! holds for the line:
//!
//! * nothing is done unless the person turned it on, at this computer;
//! * only the tools in [`TOOLS`], one step after another, for one booking ("run") at a time;
//! * the same step is never done twice, though the line broke before its answer was heard;
//! * a line that is lost keeps the booking for half an hour. When the booking ends, it is turned
//!   off, or this computer is disconnected, whatever is under way stops and its pages close.
//!
//! The frames are written down in `docs/booking-plan.md`.

use std::collections::VecDeque;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use futures::FutureExt;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::{mpsc, watch, OwnedMutexGuard};
use tokio::time::Instant;

use crate::{lock, Inner};

/// What a step can be. Whatever else the server asks for is refused.
pub const TOOLS: [&str; 12] = [
    "open", "read", "look", "click", "type", "scroll", "back", "wait", "close", "tabs", "again",
    "sign_in",
];
/// How long a booking is kept while there is no line.
const KEPT: Duration = Duration::from_secs(30 * 60);
/// The server lets a question wait for twelve hours. One it says nothing of for longer is over.
const SILENT: Duration = Duration::from_secs(13 * 3600);
/// Steps that wait their turn.
const MOST_WAITING: usize = 8;
/// Steps that are remembered, so that none is done twice, and answers that can be given again.
const REMEMBERED: usize = 64;
const ANSWERS: usize = 6;
const TEXT_MAX: usize = 60_000;
/// Of a picture, with the words before it.
pub const IMAGE_MAX: usize = 350 * 1024;
/// The server takes frames of 512 KB.
const FRAME_MAX: usize = 500 * 1024;

const OFF: &str = "Booking appointments is not turned on at this computer. It is a switch in \
                   the Promptly app there, in Settings, General.";
const OVER: &str = "This booking has ended.";
const BUSY: &str = "This computer is busy with another booking.";
const STRANGE: &str = "This computer did not understand that step.";

/// One thing to do in the booking browser.
#[derive(Debug, Clone, PartialEq)]
pub struct Step {
    pub tool: String,
    pub args: Value,
    /// The name of the one button the person has said yes to.
    pub allowed: Option<String>,
}

/// What came of it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Handed {
    pub text: Option<String>,
    /// A `data:image/jpeg` address of at most [`IMAGE_MAX`].
    pub image: Option<String>,
    /// It stopped at something that is the person's to say.
    pub ask: Option<Value>,
}

/// What does the steps. The app gives it.
#[async_trait]
pub trait Hands: Send + Sync {
    /// Does one step. `Err` is a plain sentence. Dropped when the booking ends meanwhile.
    async fn hand(&self, step: Step) -> Result<Handed, String>;
    /// The person has something to do at the page, or, with `watch`, only wants to look on.
    fn show(&self, why: Option<String>, watch: bool);
    /// They said elsewhere that it is done: the window goes, and the steps go on.
    fn hide(&self);
    /// The page as it is now, for the person who looks on from afar: a `data:image/jpeg` address.
    /// It comes when something has changed since the last one, or at once when `fresh`; `None`
    /// when nothing has for a while.
    async fn view(&self, fresh: bool) -> Option<String>;
    /// The booking is over: closes what it had open, and forgets what was typed.
    async fn end(&self);
}

/// What the settings show.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Shown {
    /// This app can do it at all.
    pub can: bool,
    pub on: bool,
    /// It signs in with what the person's Passwords hold.
    pub logins: bool,
    /// A booking is under way.
    pub working: bool,
}

struct Known {
    id: String,
    answer: Option<Value>,
    /// It went out on a line that was there.
    sent: bool,
}

struct Run {
    id: String,
    /// Dropped when it is over.
    _over: watch::Sender<()>,
    until: watch::Receiver<()>,
    known: VecDeque<Known>,
    heard: Instant,
    /// The line was lost since the server last spoke of this one.
    lost: bool,
    /// A picture was asked for, and is on its way.
    viewed: bool,
}

#[derive(Default)]
struct State {
    line: Option<mpsc::UnboundedSender<Value>>,
    run: Option<Run>,
    /// The person said "Done", and the server does not know yet.
    done: Option<String>,
    /// Counts what happened, for the clocks to see whether they are still meant.
    turn: u64,
}

/// The booking under way, whatever happens to the line.
#[derive(Default)]
pub(crate) struct Desk {
    hands: Mutex<Option<Arc<dyn Hands>>>,
    state: Mutex<State>,
    /// Steps, and the end of a booking, one after another in the order they came.
    turn: Arc<tokio::sync::Mutex<()>>,
}

fn good_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn refusal(id: &str, why: &str) -> Value {
    json!({ "t": "handed", "id": id, "ok": false, "error": why })
}

/// The answer to a step, within what the server takes.
fn answer(id: &str, done: Result<Handed, String>) -> Value {
    let done = match done {
        Ok(done) => done,
        Err(why) => return refusal(id, &why.chars().take(1000).collect::<String>()),
    };
    if done.image.as_ref().is_some_and(|i| i.len() > IMAGE_MAX) {
        return refusal(id, "The picture of the page was too large to send.");
    }
    let mut most = TEXT_MAX;
    loop {
        let mut msg = json!({ "t": "handed", "id": id, "ok": true });
        if let Some(text) = &done.text {
            msg["text"] = text.chars().take(most).collect::<String>().into();
        }
        if let Some(image) = &done.image {
            msg["image"] = image.as_str().into();
        }
        if let Some(ask) = &done.ask {
            msg["ask"] = ask.clone();
        }
        if most < 1000 || msg.to_string().len() <= FRAME_MAX {
            return msg;
        }
        most /= 2;
    }
}

impl Desk {
    fn hands(&self) -> Option<Arc<dyn Hands>> {
        lock(&self.hands).clone()
    }

    pub(crate) fn shown(&self, on: bool, logins: bool) -> Shown {
        let can = self.hands().is_some();
        Shown {
            can,
            on: can && on,
            logins,
            working: lock(&self.state).run.is_some(),
        }
    }

    /// What the server is told: after its welcome, and when it changes.
    pub(crate) fn message(&self, on: bool) -> Value {
        json!({ "t": "hands", "on": on && self.hands().is_some(), "v": 1 })
    }

    /// "Done", when the server is still to hear it.
    pub(crate) fn done(&self) -> Option<Value> {
        let run = lock(&self.state).done.take()?;
        Some(json!({ "t": "hand_done", "run": run }))
    }

    /// That did not get through: it is said on the next line.
    pub(crate) fn not_heard(&self, done: &Value) {
        lock(&self.state).done = done["run"].as_str().map(str::to_owned);
    }

    /// Something about the window has changed. Not said again when it isn't heard: the next step
    /// that is done says as much.
    pub(crate) fn window_is(&self, seen: bool, held: bool) {
        let s = lock(&self.state);
        if let (Some(line), Some(run)) = (&s.line, &s.run) {
            let _ = line.send(json!({
                "t": "hand_window", "run": run.id, "seen": seen, "held": held,
            }));
        }
    }

    pub(crate) fn line_ends(&self) {
        lock(&self.state).line = None;
    }

    /// The server is there. What it has not heard is said again.
    pub(crate) fn line_is(&self, out: mpsc::UnboundedSender<Value>) {
        let mut s = lock(&self.state);
        if let Some(run) = &mut s.run {
            for k in run.known.iter_mut().filter(|k| !k.sent) {
                if let Some(answer) = &k.answer {
                    k.sent = out.send(answer.clone()).is_ok();
                }
            }
        }
        s.line = Some(out);
    }
}

impl Inner {
    /// The person looks on from their phone. One picture for each time it is asked, one at a time.
    fn view(self: &Arc<Self>, run: &str, fresh: bool) {
        let Some(hands) = self.desk.hands() else {
            return;
        };
        let (id, mut until) = {
            let mut s = lock(&self.desk.state);
            let Some(r) = s.run.as_mut().filter(|r| r.id == run && !r.viewed) else {
                return;
            };
            r.viewed = true;
            (r.id.clone(), r.until.clone())
        };
        let me = self.clone();
        tokio::spawn(async move {
            let image = tokio::select! {
                biased;
                _ = until.changed() => return,
                image = hands.view(fresh) => image,
            };
            let mut msg = json!({ "t": "hand_view", "run": id });
            if let Some(image) = image.filter(|i| i.len() <= IMAGE_MAX) {
                msg["image"] = image.into();
            }
            let mut s = lock(&me.desk.state);
            let State { line, run, .. } = &mut *s;
            if let Some(run) = run.as_mut().filter(|r| r.id == id) {
                run.viewed = false;
                if let Some(line) = line {
                    let _ = line.send(msg);
                }
            }
        });
    }

    /// One of the server's words about a booking.
    pub(crate) fn handed_over(self: &Arc<Self>, msg: &Value) {
        let word = |key: &str| msg[key].as_str().unwrap_or_default();
        let run = word("run");
        match word("t") {
            "hand" => self.hand(msg),
            "hand_watch" => self.view(run, msg["fresh"] == json!(true)),
            "hand_hide" => {
                let mine = lock(&self.desk.state)
                    .run
                    .as_ref()
                    .is_some_and(|r| r.id == run);
                if let (true, Some(hands)) = (mine, self.desk.hands()) {
                    hands.hide();
                }
            }
            "hand_show" => {
                let mine = {
                    let mut s = lock(&self.desk.state);
                    s.run.as_mut().filter(|r| r.id == run).map(|r| {
                        (r.heard, r.lost) = (Instant::now(), false);
                    })
                };
                if let (Some(()), Some(hands)) = (mine, self.desk.hands()) {
                    let why = msg["why"].as_str();
                    let watch = msg["watch"] == json!(true);
                    hands.show(why.map(|w| w.chars().take(300).collect()), watch);
                }
            }
            "hand_end" => {
                let mine = lock(&self.desk.state)
                    .run
                    .as_ref()
                    .is_some_and(|r| r.id == run);
                if mine {
                    let me = self.clone();
                    // Its place in the row is taken before the next word is heard.
                    let over = self.over();
                    tokio::spawn(async move {
                        over.await;
                        me.set(|_| {});
                    });
                }
            }
            _ => {}
        }
    }

    fn hand(self: &Arc<Self>, msg: &Value) {
        let word = |key: &str| msg[key].as_str().unwrap_or_default();
        let (id, run, tool) = (word("id"), word("run"), word("tool"));
        if !good_id(id) {
            return;
        }
        let say = |answer: Value| {
            if let Some(line) = &lock(&self.desk.state).line {
                let _ = line.send(answer);
            }
        };
        let on = lock(&self.saved).hands;
        let Some(hands) = self.desk.hands().filter(|_| on) else {
            return say(refusal(id, OFF));
        };
        let step = Step {
            tool: tool.to_owned(),
            args: match &msg["args"] {
                Value::Null => json!({}),
                args => args.clone(),
            },
            allowed: msg["allowed"].as_str().map(str::to_owned),
        };
        let long = step.allowed.as_ref().is_some_and(|a| a.len() > 2000);
        if !good_id(run) || !step.args.is_object() || long {
            return say(refusal(id, STRANGE));
        }
        if !TOOLS.contains(&tool) {
            return say(refusal(id, "A booking can't do that on this computer."));
        }
        let mut s = lock(&self.desk.state);
        let mut before = None;
        if let Some(had) = s.run.as_ref().filter(|r| r.id != run) {
            // One the server lost sight of (it was started again) does not stand in the way.
            if !had.lost {
                drop(s);
                return say(refusal(id, BUSY));
            }
            drop(s);
            before = Some(self.over());
            s = lock(&self.desk.state);
        }
        let new = s.run.is_none();
        let now = Instant::now();
        let r = s.run.get_or_insert_with(|| {
            let (over, until) = watch::channel(());
            Run {
                id: run.to_owned(),
                _over: over,
                until,
                known: VecDeque::new(),
                heard: now,
                lost: false,
                viewed: false,
            }
        });
        (r.heard, r.lost) = (now, false);
        if let Some(known) = r.known.iter_mut().find(|k| k.id == id) {
            // Asked again, because the answer was not heard. One under way answers when it is done.
            let again = match (&known.answer, known.sent) {
                (Some(answer), _) => answer.clone(),
                (None, true) => refusal(id, "That was done already."),
                (None, false) => return,
            };
            known.sent = true;
            drop(s);
            return say(again);
        }
        if r.known
            .iter()
            .filter(|k| k.answer.is_none() && !k.sent)
            .count()
            >= MOST_WAITING
        {
            drop(s);
            return say(refusal(id, "Too many steps at once."));
        }
        while r.known.len() >= REMEMBERED {
            r.known.pop_front();
        }
        r.known.push_back(Known {
            id: id.to_owned(),
            answer: None,
            sent: false,
        });
        let mut until = r.until.clone();
        drop(s);
        let (me, id) = (self.clone(), id.to_owned());
        let turn = self.in_turn();
        tokio::spawn(async move {
            if let Some(before) = before {
                before.await;
            }
            let _turn = turn.await;
            let done = tokio::select! {
                biased;
                _ = until.changed() => Err(OVER.to_owned()),
                done = hands.hand(step) => done,
            };
            me.step_done(&id, answer(&id, done));
        });
        if new {
            tracing::info!("a booking began on this computer");
            self.set(|_| {});
            self.watch_silence();
        }
    }

    /// Takes a place in the row now, and is there when its turn has come.
    fn in_turn(&self) -> impl Future<Output = OwnedMutexGuard<()>> + Send + 'static {
        let mut turn = Box::pin(self.desk.turn.clone().lock_owned());
        // The lock is a fair one, but only to who has asked for it once.
        let first = (&mut turn).now_or_never();
        async move {
            match first {
                Some(turn) => turn,
                None => turn.await,
            }
        }
    }

    fn step_done(&self, id: &str, answer: Value) {
        let mut s = lock(&self.desk.state);
        let State { line, run, .. } = &mut *s;
        let sent = line
            .as_ref()
            .is_some_and(|line| line.send(answer.clone()).is_ok());
        let Some(run) = run else { return };
        if let Some(k) = run.known.iter_mut().find(|k| k.id == id) {
            (k.answer, k.sent) = (Some(answer), sent);
        }
        // Pictures are large. Of the older ones only that they were done is kept.
        let mut kept = 0;
        for k in run.known.iter_mut().rev() {
            if k.answer.is_some() {
                kept += 1;
                if kept > ANSWERS {
                    (k.answer, k.sent) = (None, true);
                }
            }
        }
    }

    /// The line is gone. The booking waits for the next one, for a while.
    pub(crate) fn line_lost(self: &Arc<Self>) {
        let turn = {
            let mut s = lock(&self.desk.state);
            s.line = None;
            s.turn += 1;
            let turn = s.turn;
            let Some(run) = &mut s.run else { return };
            run.lost = true;
            turn
        };
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(KEPT).await;
            let still = {
                let s = lock(&me.desk.state);
                s.turn == turn && s.run.as_ref().is_some_and(|r| r.lost)
            };
            if still {
                tracing::info!("a booking was let go: the server did not come back to it");
                me.over().await;
                me.set(|_| {});
            }
        });
    }

    /// Lets go of one the server never speaks of again.
    fn watch_silence(self: &Arc<Self>) {
        let me = Arc::downgrade(self);
        let Some(mut until) = lock(&self.desk.state).run.as_ref().map(|r| r.until.clone()) else {
            return;
        };
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = until.changed() => return,
                    () = tokio::time::sleep(SILENT / 4) => {}
                }
                let Some(me) = me.upgrade() else { return };
                let long = lock(&me.desk.state)
                    .run
                    .as_ref()
                    .is_some_and(|r| r.heard.elapsed() > SILENT);
                if long {
                    me.over().await;
                    me.set(|_| {});
                    return;
                }
            }
        });
    }

    /// Ends the booking there is: its step stops now, and its pages close in its turn.
    pub(crate) fn over(self: &Arc<Self>) -> impl Future<Output = ()> + Send + 'static {
        let had = {
            let mut s = lock(&self.desk.state);
            s.done = None;
            s.run.take().is_some()
        };
        let hands = self.desk.hands().filter(|_| had);
        let turn = self.in_turn();
        async move {
            let _turn = turn.await;
            if let Some(hands) = hands {
                hands.end().await;
                tracing::info!("a booking ended on this computer");
            }
        }
    }

    /// The person is done with what was theirs to do.
    pub(crate) fn hand_done(&self) {
        let mut s = lock(&self.desk.state);
        s.done = s.run.as_ref().map(|r| r.id.clone());
    }

    pub(crate) fn hands_are(&self, hands: Arc<dyn Hands>) {
        *lock(&self.desk.hands) = Some(hands);
    }
}
