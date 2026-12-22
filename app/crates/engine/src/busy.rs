//! Which workspace folders have a turn running in them, and the gate that keeps a restore
//! and a turn from interleaving.
//!
//! Threads of one project share its folder (the `Local` workspace), so "is a turn running"
//! is asked of the folder, not of one thread. A turn marks itself busy only while holding
//! the folder's gate for reading, and a restore holds it for writing from its check to its
//! end: either the turn was marked first (the restore sees it and refuses) or the turn waits
//! until the restore is done.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pp_protocol::ApiError;
use tokio::sync::{OwnedRwLockWriteGuard, RwLock};

/// How long a restore waits for turns that are marking themselves busy.
const GATE_WAIT: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Busy {
    /// Thread id to the folder its running turn works in.
    running: Arc<Mutex<HashMap<String, PathBuf>>>,
    /// One gate per folder ever used (one small entry each).
    gates: Mutex<HashMap<PathBuf, Arc<RwLock<()>>>>,
}

/// A running turn's mark. Dropping it (the turn ended, or its actor is gone) clears it.
pub struct Mark {
    running: Arc<Mutex<HashMap<String, PathBuf>>>,
    thread_id: String,
}

impl Drop for Mark {
    fn drop(&mut self) {
        self.running
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&self.thread_id);
    }
}

/// Folders are compared as the engine stores them, without case on Windows.
fn key(folder: &Path) -> PathBuf {
    let text = folder.to_string_lossy().replace('\\', "/");
    let text = text.trim_end_matches('/');
    if cfg!(windows) {
        PathBuf::from(text.to_lowercase())
    } else {
        PathBuf::from(text)
    }
}

impl Busy {
    fn gate(&self, folder: &Path) -> Arc<RwLock<()>> {
        self.gates
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .entry(key(folder))
            .or_default()
            .clone()
    }

    /// Mark `thread_id`'s turn as running in `folder`. Waits while a restore of that folder
    /// runs.
    pub async fn mark(&self, thread_id: &str, folder: &Path) -> Mark {
        let gate = self.gate(folder);
        let _read = gate.read().await;
        self.running
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(thread_id.to_owned(), key(folder));
        Mark {
            running: self.running.clone(),
            thread_id: thread_id.to_owned(),
        }
    }

    /// Whether a turn is running anywhere.
    pub fn any(&self) -> bool {
        !self
            .running
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .is_empty()
    }

    /// Whether any thread has a turn running in `folder`.
    pub fn folder_busy(&self, folder: &Path) -> bool {
        let k = key(folder);
        self.running
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .values()
            .any(|f| *f == k)
    }

    /// Whether `thread_id` has a turn running.
    #[cfg(test)]
    pub fn thread_busy(&self, thread_id: &str) -> bool {
        self.running
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .contains_key(thread_id)
    }

    /// Hold `folder` against new turns, if no turn runs in it now. The answer is held for as
    /// long as the restore runs.
    pub async fn hold_for_restore(
        &self,
        folder: &Path,
    ) -> Result<OwnedRwLockWriteGuard<()>, ApiError> {
        let gate = self.gate(folder);
        let held = tokio::time::timeout(GATE_WAIT, gate.write_owned())
            .await
            .map_err(|_| {
                ApiError::conflict("A turn is starting in this folder. Try again in a moment.")
            })?;
        if self.folder_busy(folder) {
            return Err(ApiError::conflict(
                "A turn is running in this folder (in this thread or another thread of the \
                 project). Stop it before going back to a saved point.",
            ));
        }
        Ok(held)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_turn_in_any_thread_of_the_folder_blocks_a_restore() {
        let busy = Busy::default();
        let folder = Path::new("/projects/one");
        let mark = busy.mark("t1", folder).await;
        assert!(busy.thread_busy("t1"));
        assert!(!busy.thread_busy("t2"));
        let e = busy.hold_for_restore(folder).await.unwrap_err();
        assert_eq!(e.code, "conflict");
        assert!(busy
            .hold_for_restore(Path::new("/projects/two"))
            .await
            .is_ok());
        drop(mark);
        assert!(busy.hold_for_restore(folder).await.is_ok());
    }

    #[tokio::test]
    async fn a_turn_waits_while_a_restore_holds_the_folder() {
        let busy = Arc::new(Busy::default());
        let folder = PathBuf::from("/projects/one");
        let held = busy.hold_for_restore(&folder).await.unwrap();
        let b = busy.clone();
        let f = folder.clone();
        let turn = tokio::spawn(async move { b.mark("t1", &f).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(!turn.is_finished(), "the turn started during the restore");
        assert!(!busy.thread_busy("t1"));
        drop(held);
        let _mark = turn.await.unwrap();
        assert!(busy.thread_busy("t1"));
    }
}
