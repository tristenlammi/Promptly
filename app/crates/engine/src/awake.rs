//! The computer is kept from going to sleep by itself for as long as a turn is running
//! anywhere, unless the person turned that off (`Settings.keep_awake`).
//!
//! Looked at every few seconds rather than at each turn's start and end: a few seconds late
//! does not matter here, and nothing in a turn's path can then forget to let go.

use std::sync::Arc;
use std::time::Duration;

use crate::core::Engine;

const EVERY: Duration = Duration::from_secs(5);

/// Start watching. Ends by itself when the engine is gone.
pub fn watch(engine: &Arc<Engine>) {
    let engine = Arc::downgrade(engine);
    tokio::spawn(async move {
        let awake = pp_proc::Awake::new();
        let mut held = false;
        loop {
            tokio::time::sleep(EVERY).await;
            let Some(engine) = engine.upgrade() else {
                return;
            };
            let want = engine.busy.any()
                && engine
                    .store
                    .settings()
                    .await
                    .map(|s| s.keep_awake)
                    .unwrap_or(true);
            if want != held {
                awake.set(want);
                held = want;
                tracing::info!(
                    "{}",
                    if want {
                        "a turn is running: the computer is kept awake"
                    } else {
                        "the computer may sleep again"
                    }
                );
            }
        }
    });
}
