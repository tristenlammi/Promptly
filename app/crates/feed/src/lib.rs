//! The models on this computer, for the person's own Promptly account.
//!
//! Once the person has allowed it, the app keeps one line open to their Promptly server and
//! answers the chat messages they send there with the agents on this computer, each signed in
//! by the person themselves. So the same subscriptions work from their phone.
//!
//! What holds, and where:
//!
//! * **Outbound only.** The app dials the server ([`line`]); nothing listens here.
//! * **Text only.** A message comes in, an answer goes out. No sign-in, no key, no file and
//!   no path of this computer is ever sent.
//! * **Nothing of this computer.** Each message is answered by a session of its own in an
//!   empty folder. The only tools it has are Promptly's: a call goes to the server, which
//!   runs it there as it does for any model ([`tools`]). An agent that reaches for anything
//!   else, or asks for anything, is stopped ([`answer`]).
//! * **Only the agents the person ticked** ([`Choice`]).
//! * **Projects from away** is a thing of its own, off until it is turned on here ([`away`]).
//! * **Booking an appointment** is one too: single steps in a browser that has nothing of the
//!   person's, off until it is turned on here ([`hands`]).
//! * **The server decides who**: it passes on nothing but the owner's own chat messages. The
//!   key it gave this computer ([`saved`]) opens this line and nothing else.

mod answer;
pub mod away;
mod borrow;
pub mod hands;
mod line;
mod offer;
mod pair;
mod saved;
pub mod there;
mod tools;
pub mod trust;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use pp_providers::Registry;
use serde::Serialize;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

pub use borrow::{Borrow, Ended};
pub use offer::Choice;
use saved::{Link, Saved};
pub use there::{Said, There};

/// Where things stand.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Stage {
    #[default]
    Off,
    /// Waiting for the person's yes in Promptly, which shows the same code.
    Asking {
        code: String,
    },
    Connecting,
    On,
    /// The server does not answer now; it is tried again by itself.
    Away,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Status {
    #[serde(flatten)]
    pub stage: Stage,
    /// Whose account it is.
    pub username: Option<String>,
    /// Why it ended, when it was not the person here who ended it.
    pub ended: Option<String>,
    pub agents: Vec<Choice>,
    /// Opening this computer's projects from the person's other devices.
    pub projects: away::Away,
    /// Booking appointments from this computer.
    pub booking: hands::Shown,
}

/// Cheap to clone; clones are the same feed.
#[derive(Clone)]
pub struct Feed {
    inner: Arc<Inner>,
}

pub(crate) struct Inner {
    dir: PathBuf,
    /// What this computer calls itself.
    name: String,
    registry: Registry,
    saved: Mutex<Saved>,
    pub(crate) keeper: saved::Keeper,
    status: watch::Sender<Status>,
    /// The one task there is: asking for a yes, or holding the line.
    work: Mutex<Option<Work>>,
    live: Mutex<away::Live>,
    desk: hands::Desk,
    /// This computer, to the person's others.
    pub(crate) me: Arc<trust::Me>,
}

struct Work {
    task: JoinHandle<()>,
    tell: mpsc::UnboundedSender<Tell>,
}

/// What the holder of the line is told from outside.
pub(crate) enum Tell {
    /// What is offered may have changed.
    Offers,
    News(away::News),
    /// The device of this name waits for a yes.
    Asks(String),
    /// End: `forget` also takes this computer off the server's list.
    End {
        forget: bool,
    },
}

pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Feed {
    /// `dir` is a folder of the feed's own.
    pub fn new(dir: &Path, name: String, registry: Registry) -> Self {
        // An answer that was cut short by a crash may have left its folder.
        let _ = std::fs::remove_dir_all(dir.join(answer::SCRATCH));
        let saved = saved::load(dir);
        Self {
            inner: Arc::new(Inner {
                dir: dir.to_owned(),
                name,
                registry,
                saved: Mutex::new(saved),
                keeper: Default::default(),
                status: watch::Sender::new(Status::default()),
                work: Mutex::new(None),
                live: Mutex::default(),
                desk: Default::default(),
                me: trust::Me::load(dir),
            }),
        }
    }

    pub fn status(&self) -> Status {
        self.inner.status()
    }

    /// Wakes whenever [`Feed::status`] may have changed.
    pub fn changes(&self) -> watch::Receiver<Status> {
        self.inner.status.subscribe()
    }

    /// The person's server is `server` now (or none). Holds the line when this computer was
    /// allowed there, and forgets it when it was allowed somewhere else.
    pub async fn server_is(&self, server: Option<&str>) {
        let known = lock(&self.inner.saved).link.clone();
        match (known, server) {
            (Some(link), Some(server)) if link.server == server => {
                if lock(&self.inner.work).is_none() {
                    self.hold(link);
                }
            }
            (Some(_), _) => self.disconnect().await,
            (None, _) => self.end(false).await,
        }
    }

    /// Asks `server` to let this computer answer for whoever says yes there. Returns the code
    /// to compare; what comes of it is in [`Feed::status`].
    pub async fn connect(&self, server: &str) -> Result<String, String> {
        self.end(false).await;
        self.inner.set(|s| s.ended = None);
        let asked = pair::start(server, &self.inner.name).await?;
        let code = asked.code.clone();
        self.inner.stage(Stage::Asking { code: code.clone() });
        let me = self.clone();
        let server = server.to_owned();
        self.work(move |tell| async move {
            let linked = tokio::select! {
                got = pair::wait(&server, &asked) => got,
                // Whatever it is told while it asks, it is to stop asking.
                _ = told(tell) => return,
            };
            match linked {
                Ok(link) => {
                    lock(&me.inner.saved).link = Some(link.clone());
                    me.inner.keep();
                    me.hold(link);
                }
                Err(why) => {
                    me.inner.set(|s| {
                        s.stage = Stage::Off;
                        s.ended = Some(why);
                    });
                }
            }
        });
        Ok(code)
    }

    /// Stops answering and forgets the server's key; the server is told, when it can be.
    pub async fn disconnect(&self) {
        self.end(true).await;
        self.inner.forget_link();
        self.inner.set(|s| {
            s.stage = Stage::Off;
            s.username = None;
        });
    }

    /// Offer this agent's models, or stop offering them.
    pub fn offer(&self, agent: &str, on: bool) {
        {
            let mut saved = lock(&self.inner.saved);
            saved.agents.insert(agent.to_owned(), on);
        }
        self.changed();
    }

    /// What the server knows this computer by, once it was allowed there.
    pub fn known_as(&self) -> Option<String> {
        lock(&self.inner.saved).link.as_ref().map(|l| l.id.clone())
    }

    /// What there is to open from away, once there is an engine.
    pub fn projects_are(&self, projects: Arc<dyn away::Projects>) {
        lock(&self.inner.live).projects = Some(projects);
        self.tell(Tell::Offers);
    }

    /// Lets the person open this computer's projects from their other devices, or not.
    pub fn open_projects(&self, on: bool) {
        self.inner.away_on(on);
        self.changed();
    }

    /// What books appointments here, once the app can.
    pub fn hands_are(&self, hands: Arc<dyn hands::Hands>) {
        self.inner.hands_are(hands);
        self.tell(Tell::Offers);
    }

    /// Lets the person's Promptly book appointments from this computer, or not. Turned off, a
    /// booking that is under way ends here.
    pub async fn book_here(&self, on: bool) {
        lock(&self.inner.saved).hands = on;
        if !on {
            self.inner.over().await;
        }
        self.changed();
    }

    pub fn books_here(&self) -> bool {
        lock(&self.inner.saved).hands
    }

    /// Whether a booking may sign in with what the person's Passwords hold.
    pub fn use_logins(&self, on: bool) {
        lock(&self.inner.saved).no_logins = !on;
        self.changed();
    }

    pub fn uses_logins(&self) -> bool {
        !lock(&self.inner.saved).no_logins
    }

    /// The person has done what the booking waited for.
    pub fn hand_done(&self) {
        self.inner.hand_done();
        self.tell(Tell::Offers);
    }

    /// Whether the booking window is in sight, and whether the person has taken it over: then
    /// the steps wait for them.
    pub fn hand_window(&self, seen: bool, held: bool) {
        self.inner.desk.window_is(seen, held);
    }

    /// Ends the booking under way, if there is one.
    pub async fn end_booking(&self) {
        self.inner.over().await;
        self.inner.set(|_| {});
    }

    /// The person's answer to the device in [`away::Away::asking`].
    pub fn answer_device(&self, id: &str, yes: bool) {
        self.inner.away_answer(id, yes);
        self.inner.set(|_| {});
    }

    /// This computer's own key, by which its person's other computers know it.
    pub fn me(&self) -> Arc<trust::Me> {
        self.inner.me.clone()
    }

    /// The person, here, lets in a computer whose key they have just compared: the way back
    /// from one that let this one in.
    pub fn let_in(&self, key: &trust::Key, name: &str) {
        self.inner.away_on(true);
        self.inner.allow(key, name);
        self.changed();
    }

    pub fn remove_device(&self, id: &str) {
        self.inner.away_remove(id);
        self.changed();
    }

    /// Tells the person where they are, when they open projects from away at all.
    pub fn news(&self, news: away::News) {
        let saved = lock(&self.inner.saved).away.clone();
        if saved.on && !saved.devices.is_empty() {
            self.tell(Tell::News(news));
        }
    }

    /// Something of what is remembered changed: kept, shown and told.
    fn changed(&self) {
        self.inner.keep();
        self.inner.set(|_| {});
        self.tell(Tell::Offers);
    }

    fn tell(&self, what: Tell) {
        self.inner.tell(what);
    }

    /// Ends what is running, answers included, for the app to close.
    pub async fn stop(&self) {
        self.end(false).await;
        self.inner.keeper.settle().await;
    }

    async fn end(&self, forget: bool) {
        let Some(mut work) = lock(&self.inner.work).take() else {
            return;
        };
        let _ = work.tell.send(Tell::End { forget });
        if tokio::time::timeout(line::END_LIMIT, &mut work.task)
            .await
            .is_err()
        {
            work.task.abort();
        }
        self.inner.over().await;
        self.inner.stage(Stage::Off);
    }

    fn hold(&self, link: Link) {
        let inner = self.inner.clone();
        inner.set(|s| {
            s.stage = Stage::Connecting;
            s.username = Some(link.username.clone());
            s.ended = None;
        });
        self.work(move |tell| line::hold(inner, link, tell));
    }

    fn work<F, Fut>(&self, f: F)
    where
        F: FnOnce(mpsc::UnboundedReceiver<Tell>) -> Fut,
        Fut: std::future::Future<Output = ()> + Send + 'static,
    {
        let (tell, told) = mpsc::unbounded_channel();
        let mut slot = lock(&self.inner.work);
        let task = tokio::spawn(f(told));
        *slot = Some(Work { task, tell });
    }
}

async fn told(mut tell: mpsc::UnboundedReceiver<Tell>) {
    while let Some(t) = tell.recv().await {
        if matches!(t, Tell::End { .. }) {
            return;
        }
    }
}

impl Inner {
    pub(crate) fn status(&self) -> Status {
        let mut s = self.status.borrow().clone();
        s.agents = offer::choices(&self.registry.cached(), &lock(&self.saved).agents);
        s.projects = self.away_shown();
        let (on, logins) = {
            let saved = lock(&self.saved);
            (saved.hands, !saved.no_logins)
        };
        s.booking = self.desk.shown(on, logins);
        s
    }

    pub(crate) fn tell(&self, what: Tell) {
        if let Some(work) = lock(&self.work).as_ref() {
            let _ = work.tell.send(what);
        }
    }

    pub(crate) fn set(&self, change: impl FnOnce(&mut Status)) {
        self.status.send_modify(change);
    }

    pub(crate) fn stage(&self, stage: Stage) {
        self.set(|s| s.stage = stage);
    }

    /// The next account is somebody else's until it is known: no device is taken along, and
    /// nothing is booked for them.
    fn forget_link(&self) {
        {
            let mut saved = lock(&self.saved);
            saved.link = None;
            saved.away = away::SavedAway::default();
            (saved.hands, saved.no_logins) = (false, false);
        }
        self.keep();
    }

    fn keep(&self) {
        saved::save(&self.keeper, &self.dir, &self.saved);
    }

    /// The server no longer knows this computer: somebody removed it there.
    pub(crate) fn removed(&self) {
        self.forget_link();
        self.set(|s| {
            s.stage = Stage::Off;
            s.username = None;
            s.ended = Some("This computer was removed in Promptly.".into());
        });
    }
}

#[cfg(test)]
mod tests;
