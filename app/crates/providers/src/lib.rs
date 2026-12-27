//! Every provider the app has, in one place: the list the engine starts sessions from, and
//! the `providers.*` methods of the API.
//!
//! The registry remembers the last look at the providers. `providers.list` answers from it at
//! once; a look probes every provider at the same time, gives each 15 s, and never lets one
//! that hangs or panics hold up the rest. Nothing here reads a credential: what each
//! program says about itself is all there is.

mod hints;
mod newest;
mod sanitize;
mod state;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use pp_protocol::api::providers::{
    ProviderInfo, ProvidersList, ProvidersListResult, ProvidersRefresh,
};
use pp_protocol::Empty;
use pp_provider::Provider;
use pp_rpc::{Ctx, Router};

use state::{State, REFRESH_EVERY};

/// Cheap to clone; clones share one cache.
#[derive(Clone)]
pub struct Registry {
    state: Arc<State>,
}

impl Default for Registry {
    fn default() -> Self {
        Self::new(Vec::new())
    }
}

impl Registry {
    pub fn new(providers: Vec<Arc<dyn Provider>>) -> Self {
        Self {
            state: Arc::new(State::new(providers, None)),
        }
    }

    /// The same, asking `package_list` which versions are the newest.
    fn asking(providers: Vec<Arc<dyn Provider>>, package_list: &str) -> Self {
        Self {
            state: Arc::new(State::new(providers, Some(package_list.to_owned()))),
        }
    }

    /// Every provider the app ships with. `with_fake` adds the scripted agent (development
    /// and tests; the released app leaves it out unless asked).
    pub fn standard(with_fake: bool) -> Self {
        Self::standard_and(with_fake, Vec::new())
    }

    /// The same, with `more` after them.
    pub fn standard_and(with_fake: bool, more: Vec<Arc<dyn Provider>>) -> Self {
        let mut providers: Vec<Arc<dyn Provider>> = vec![
            Arc::new(pp_provider_claude::ClaudeProvider::new()),
            Arc::new(pp_provider_codex::CodexProvider::new()),
        ];
        for agent in pp_provider_acp::known_agents() {
            providers.push(Arc::new(pp_provider_acp::AcpProvider::new(agent)));
        }
        if with_fake {
            providers.push(Arc::new(pp_provider_fake::FakeProvider::new()));
        }
        providers.extend(more);
        Self::asking(providers, newest::PACKAGE_LIST)
    }

    pub fn get(&self, id: &str) -> Option<Arc<dyn Provider>> {
        self.state
            .providers()
            .iter()
            .find(|p| p.id() == id)
            .cloned()
    }

    pub fn ids(&self) -> Vec<String> {
        self.state
            .providers()
            .iter()
            .map(|p| p.id().to_owned())
            .collect()
    }

    /// Look at every provider now, all at once, each with a 15 s limit, and remember the
    /// result. Joins a look already under way. Ordered: installed and signed in, installed,
    /// the rest.
    pub async fn probe_all(&self) -> Vec<ProviderInfo> {
        self.state.look().await.as_ref().clone()
    }

    /// What the last look found, in the same order as `providers.list`; empty before the
    /// first look has finished. Starts no look.
    pub fn cached(&self) -> Vec<ProviderInfo> {
        self.state.cached()
    }

    /// What the last look found for one provider, or `None` if it has not been seen yet.
    pub fn info(&self, id: &str) -> Option<ProviderInfo> {
        self.state.info(id)
    }

    /// Bring an installed agent up to date with its own update command, and look again. The
    /// error is a sentence for the person.
    pub async fn update(&self, id: &str) -> Result<Vec<ProviderInfo>, String> {
        self.state.update(id).await
    }
}

/// Serve `providers.list` and `providers.refresh`, and send `providers.changed` when a look
/// finds a different list. The first look starts now. While a UI has asked within the last
/// 10 minutes the list is looked at again every 5.
pub fn register(router: &mut Router, ctx: &Ctx, registry: Registry) {
    let state = registry.state.clone();
    state.set_events(ctx.events.clone());

    if tokio::runtime::Handle::try_current().is_ok() {
        let first = state.clone();
        tokio::spawn(async move {
            first.look().await;
        });
        let weak = Arc::downgrade(&state);
        tokio::spawn(async move {
            loop {
                pp_provider_acp::learned().await;
                let Some(state) = weak.upgrade() else { break };
                // The look it came out of may still be going: that one is over first.
                state.look().await;
                state.look().await;
            }
        });
        let weak = Arc::downgrade(&state);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(REFRESH_EVERY).await;
                let Some(state) = weak.upgrade() else { break };
                if state.asked_recently() {
                    state.look().await;
                }
            }
        });
    }

    let for_list = state.clone();
    router.add::<ProvidersList, _, _>(move |_: Empty| {
        let state = for_list.clone();
        async move {
            state.touch();
            Ok(ProvidersListResult {
                providers: state.list().await,
            })
        }
    });
    router.add::<ProvidersRefresh, _, _>(move |_: Empty| {
        let state = state.clone();
        async move {
            state.touch();
            let providers = state.look().await.as_ref().clone();
            tokio::spawn(state.check_newest(newest::ASK_NOW));
            Ok(ProvidersListResult { providers })
        }
    });
}

/// Keep what agents report of themselves between runs of the app, under `data_dir`.
pub fn set_cache_dir(data_dir: &std::path::Path) {
    pp_provider_acp::set_cache_dir(data_dir);
}
