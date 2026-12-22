//! The engine, run inside the shell's own process on Tauri's async runtime.

use std::path::PathBuf;
use std::time::Duration;

use pp_engine::{EngineConfig, Running};
use pp_providers::Registry;

/// How long quitting waits for the engine and the terminals before the app exits anyway.
pub const STOP_LIMIT: Duration = Duration::from_secs(10);

/// Is the scripted agent asked for (`PP_FAKE_PROVIDER=1`)?
pub fn fake_provider_wanted(value: Option<&str>) -> bool {
    value.is_some_and(|v| v.trim() == "1")
}

/// The agents on this computer. The engine and the lending of their models to Promptly
/// (`promptly::lend`) share this one list.
pub fn providers() -> Registry {
    Registry::standard(fake_provider_wanted(
        std::env::var("PP_FAKE_PROVIDER").ok().as_deref(),
    ))
}

/// Starts the engine on a port the system picks, with a fresh random token.
pub fn start(data_dir: PathBuf, providers: Registry) -> anyhow::Result<Running> {
    tauri::async_runtime::block_on(pp_engine::start(EngineConfig {
        data_dir,
        port: 0,
        token: None,
        providers,
        ui_dir: None,
    }))
}

/// Stops the engine (every turn, agent session and terminal it has), closes every terminal
/// in the process and ends what is being answered for Promptly, waiting at most
/// [`STOP_LIMIT`]. Returns whether it all finished in time.
pub async fn stop(running: Option<Running>, feed: pp_feed::Feed) -> bool {
    let both = async {
        let engine = async {
            if let Some(running) = running {
                running.stop().await;
            }
        };
        tokio::join!(engine, pp_terminal::close_all(), feed.stop());
    };
    match tokio::time::timeout(STOP_LIMIT, both).await {
        Ok(()) => true,
        Err(_) => {
            tracing::warn!(
                "the engine did not stop within {} s; exiting anyway",
                STOP_LIMIT.as_secs()
            );
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_fake_provider_only_when_asked_exactly() {
        assert!(fake_provider_wanted(Some("1")));
        assert!(fake_provider_wanted(Some(" 1 ")));
        assert!(!fake_provider_wanted(None));
        assert!(!fake_provider_wanted(Some("")));
        assert!(!fake_provider_wanted(Some("0")));
        assert!(!fake_provider_wanted(Some("true")));
    }
}
