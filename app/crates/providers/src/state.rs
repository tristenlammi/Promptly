//! What is known about the providers, and the one look at a time that refreshes it.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use futures::future::{BoxFuture, FutureExt, Shared};
use pp_protocol::api::providers::{
    AuthStatus, ProviderInfo, ProviderUpdate, ProvidersChanged, ProvidersListResult,
};
use pp_provider::{not_installed, Provider};
use pp_rpc::Events;
use tokio::time::Instant;

use crate::hints;
use crate::newest;
use crate::sanitize;

/// How long one provider's check may take before it is given up on.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
/// How often the list is looked at again while someone is using the app.
pub const REFRESH_EVERY: Duration = Duration::from_secs(5 * 60);
/// A UI counts as using the app for this long after it last asked.
pub const ASKED_WITHIN: Duration = Duration::from_secs(10 * 60);

type Look = Shared<BoxFuture<'static, Arc<Vec<ProviderInfo>>>>;

pub struct State {
    providers: Vec<Arc<dyn Provider>>,
    cache: Mutex<Option<Vec<ProviderInfo>>>,
    inflight: Mutex<Option<Look>>,
    events: Mutex<Option<Events>>,
    last_asked: Mutex<Option<Instant>>,
    /// Where to ask for the newest versions. `None`: they are not asked for.
    package_list: Option<String>,
    /// The newest version of each agent that was asked about, when, and whether it answered.
    newest: Mutex<HashMap<String, Newest>>,
    /// The agent being brought up to date.
    updating: tokio::sync::Mutex<()>,
}

struct Newest {
    version: Option<String>,
    asked: Instant,
    answered: bool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Installed and signed in first, then installed, then the rest.
fn rank(p: &ProviderInfo) -> u8 {
    match (p.installed, p.auth.status) {
        (true, AuthStatus::SignedIn) => 0,
        (true, _) => 1,
        _ => 2,
    }
}

impl State {
    pub fn new(providers: Vec<Arc<dyn Provider>>, package_list: Option<String>) -> Self {
        Self {
            providers,
            cache: Mutex::new(None),
            inflight: Mutex::new(None),
            events: Mutex::new(None),
            last_asked: Mutex::new(None),
            package_list,
            newest: Mutex::new(HashMap::new()),
            updating: tokio::sync::Mutex::new(()),
        }
    }

    pub fn providers(&self) -> &[Arc<dyn Provider>] {
        &self.providers
    }

    pub fn set_events(&self, events: Events) {
        *lock(&self.events) = Some(events);
    }

    /// Note that a UI asked, which keeps the periodic look going.
    pub fn touch(&self) {
        *lock(&self.last_asked) = Some(Instant::now());
    }

    pub fn asked_recently(&self) -> bool {
        lock(&self.last_asked).is_some_and(|t| t.elapsed() < ASKED_WITHIN)
    }

    pub fn cached(&self) -> Vec<ProviderInfo> {
        lock(&self.cache).clone().unwrap_or_default()
    }

    pub fn info(&self, id: &str) -> Option<ProviderInfo> {
        lock(&self.cache)
            .as_ref()
            .and_then(|l| l.iter().find(|p| p.id == id).cloned())
    }

    /// The last look if there is one, else wait for the first.
    pub async fn list(self: &Arc<Self>) -> Vec<ProviderInfo> {
        let cached = lock(&self.cache).clone();
        match cached {
            Some(list) => list,
            None => self.look().await.as_ref().clone(),
        }
    }

    /// Look at every provider. A look already under way is joined, not repeated.
    pub async fn look(self: &Arc<Self>) -> Arc<Vec<ProviderInfo>> {
        let shared = {
            let mut inflight = lock(&self.inflight);
            match inflight.as_ref() {
                Some(f) => f.clone(),
                None => {
                    let state = self.clone();
                    let handle = tokio::spawn(async move {
                        let list = Arc::new(state.run_look().await);
                        *lock(&state.inflight) = None;
                        tokio::spawn(state.clone().check_newest(newest::ASK_EVERY));
                        list
                    });
                    let state = self.clone();
                    let f: Look = async move {
                        match handle.await {
                            Ok(list) => list,
                            Err(_) => {
                                *lock(&state.inflight) = None;
                                Arc::new(state.cached())
                            }
                        }
                    }
                    .boxed()
                    .shared();
                    *inflight = Some(f.clone());
                    f
                }
            }
        };
        shared.await
    }

    async fn run_look(&self) -> Vec<ProviderInfo> {
        let previous = lock(&self.cache).clone();
        let started: Vec<_> = self
            .providers
            .iter()
            .map(|p| {
                let p = p.clone();
                tokio::spawn(async move { tokio::time::timeout(PROBE_TIMEOUT, p.probe()).await })
            })
            .collect();

        let mut list = Vec::with_capacity(started.len());
        for (provider, handle) in self.providers.iter().zip(started) {
            let id = provider.id();
            let last = previous
                .as_ref()
                .and_then(|l| l.iter().find(|p| p.id == id));
            let info = match handle.await {
                Ok(Ok(info)) => sanitize::bound(info, id),
                Ok(Err(_)) => degraded(
                    id,
                    last,
                    "Checking this took too long, so what is shown may be out of date.",
                ),
                Err(_) => degraded(
                    id,
                    last,
                    "Checking this failed unexpectedly, so what is shown may be out of date.",
                ),
            };
            list.push(with_default_hints(info));
        }
        list.sort_by_key(rank);
        self.note_updates(&mut list);

        let changed = {
            let mut cache = lock(&self.cache);
            let changed = cache.as_ref().is_some_and(|old| *old != list);
            *cache = Some(list.clone());
            changed
        };
        if changed {
            self.say(&list);
        }
        list
    }

    fn say(&self, list: &[ProviderInfo]) {
        if let Some(events) = lock(&self.events).clone() {
            events.emit::<ProvidersChanged>(&ProvidersListResult {
                providers: list.to_vec(),
            });
        }
    }

    /// Mark the installed agents that a newer version is known of.
    fn note_updates(&self, list: &mut [ProviderInfo]) {
        let newest = lock(&self.newest);
        for p in list {
            let known = newest.get(&p.id).and_then(|n| n.version.as_ref());
            let have = p.version.as_deref().and_then(newest::numbers);
            p.update = match (known, have) {
                (Some(version), Some(have))
                    if p.installed && newest::numbers(version) > Some(have) =>
                {
                    Some(ProviderUpdate {
                        version: version.clone(),
                        can_update: p
                            .path
                            .as_deref()
                            .is_some_and(|path| newest::way(&p.id, Path::new(path)).is_some()),
                    })
                }
                _ => None,
            };
        }
    }

    /// Ask for the newest version of each installed agent whose answer is older than
    /// `max_age`, and tell the UI when one turns out to be out of date.
    pub async fn check_newest(self: Arc<Self>, max_age: Duration) {
        let Some(list) = self.package_list.as_deref() else {
            return;
        };
        let due: Vec<String> = {
            let mut newest = lock(&self.newest);
            let due: Vec<String> = self
                .cached()
                .into_iter()
                .filter(|p| p.installed && newest::package(&p.id).is_some())
                .filter(|p| {
                    newest.get(&p.id).is_none_or(|n| {
                        let holds = if n.answered {
                            max_age
                        } else {
                            max_age.min(newest::ASK_AGAIN)
                        };
                        n.asked.elapsed() >= holds
                    })
                })
                .map(|p| p.id)
                .collect();
            for id in &due {
                // Asked for now, so that a second look does not ask as well.
                let version = newest.get(id).and_then(|n| n.version.clone());
                newest.insert(
                    id.clone(),
                    Newest {
                        version,
                        asked: Instant::now(),
                        answered: false,
                    },
                );
            }
            due
        };
        if due.is_empty() {
            return;
        }
        let answers = futures::future::join_all(due.iter().map(|id| newest::ask(list, id))).await;
        {
            let mut newest = lock(&self.newest);
            for (id, answer) in due.iter().zip(answers) {
                if let (Some(n), Some(version)) = (newest.get_mut(id), answer) {
                    n.version = Some(version);
                    n.answered = true;
                }
            }
        }
        let changed = {
            let mut cache = lock(&self.cache);
            let Some(list) = cache.as_mut() else { return };
            let before = list.clone();
            self.note_updates(list);
            (*list != before).then(|| list.clone())
        };
        if let Some(list) = changed {
            self.say(&list);
        }
    }

    /// Bring one agent up to date and look again.
    pub async fn update(self: &Arc<Self>, id: &str) -> Result<Vec<ProviderInfo>, String> {
        let Ok(_one) = self.updating.try_lock() else {
            return Err("An agent is being updated already. Wait until that is done.".into());
        };
        let info = self.info(id).filter(|p| p.installed);
        let Some((info, path)) = info.and_then(|p| p.path.clone().map(|path| (p, path))) else {
            return Err("That agent is not installed on this computer.".into());
        };
        let said = newest::run(id, Path::new(&path))
            .await
            .map_err(|why| format!("{} was not updated. It said: {why}", info.name))?;
        // A look that was under way may have seen the old version.
        self.look().await;
        let list = self.look().await.as_ref().clone();
        let version = |v: Option<String>| v.as_deref().and_then(newest::numbers);
        let now = version(
            list.iter()
                .find(|p| p.id == id)
                .and_then(|p| p.version.clone()),
        );
        let still_old = list.iter().any(|p| p.id == id && p.update.is_some());
        if still_old && now <= version(info.version.clone()) {
            return Err(format!(
                "{} is still at the version it was. Its update said: {said}",
                info.name
            ));
        }
        Ok(list)
    }
}

/// What to show for a provider whose check did not come back.
fn degraded(id: &str, last: Option<&ProviderInfo>, problem: &str) -> ProviderInfo {
    let mut info = match last {
        Some(last) => last.clone(),
        None => not_installed(id, &hints::display_name(id)),
    };
    info.problem = Some(problem.to_owned());
    info
}

fn with_default_hints(mut info: ProviderInfo) -> ProviderInfo {
    if !info.installed && info.install_hint.is_none() {
        info.install_hint = hints::default_install(&info.id);
    }
    if info.installed && info.auth.status == AuthStatus::SignedOut && info.sign_in_hint.is_none() {
        info.sign_in_hint = hints::default_sign_in(&info.id);
    }
    info
}
