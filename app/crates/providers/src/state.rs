//! What is known about the providers, and the one look at a time that refreshes it.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use futures::future::{BoxFuture, FutureExt, Shared};
use pp_protocol::api::providers::{
    AuthStatus, ProviderInfo, ProvidersChanged, ProvidersListResult,
};
use pp_provider::{not_installed, Provider};
use pp_rpc::Events;
use tokio::time::Instant;

use crate::hints;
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
    pub fn new(providers: Vec<Arc<dyn Provider>>) -> Self {
        Self {
            providers,
            cache: Mutex::new(None),
            inflight: Mutex::new(None),
            events: Mutex::new(None),
            last_asked: Mutex::new(None),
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

        let changed = {
            let mut cache = lock(&self.cache);
            let changed = cache.as_ref().is_some_and(|old| *old != list);
            *cache = Some(list.clone());
            changed
        };
        if changed {
            if let Some(events) = lock(&self.events).clone() {
                events.emit::<ProvidersChanged>(&ProvidersListResult {
                    providers: list.clone(),
                });
            }
        }
        list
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
