//! What is remembered: the server's key for this computer, and which agents it may use.
//!
//! The key is the server's own, made for this computer when the person said yes. It is no
//! agent's sign-in: all it opens is the line in [`crate::line`], and the person can take it
//! back in Promptly at any time.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::lock;

const FILE: &str = "models.json";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Saved {
    pub link: Option<Link>,
    /// The agents the person ticked or unticked; the rest stand as `offer` has them.
    pub agents: BTreeMap<String, bool>,
    /// Opening projects from away.
    pub away: crate::away::SavedAway,
    /// Booking appointments from this computer.
    pub hands: bool,
    /// It never signs in by itself.
    pub no_logins: bool,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Link {
    /// The server's origin.
    pub server: String,
    pub id: String,
    pub key: String,
    pub username: String,
}

impl std::fmt::Debug for Link {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Link")
            .field("server", &self.server)
            .finish_non_exhaustive()
    }
}

/// A missing or damaged file is nothing remembered.
pub fn load(dir: &Path) -> Saved {
    std::fs::read(dir.join(FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Saves one file away from the threads the connections run on: while the disk is busy (a big
/// copy) one small write can take many seconds, and the other side would take this computer
/// for off.
pub struct Keeper {
    /// The number of the newest word.
    next: Mutex<u64>,
    /// The number of the one in the file.
    last: Arc<Mutex<u64>>,
    waiting: watch::Sender<usize>,
}

impl Default for Keeper {
    fn default() -> Self {
        Self {
            next: Mutex::default(),
            last: Arc::default(),
            waiting: watch::Sender::new(0),
        }
    }
}

impl Keeper {
    /// Writes what `what` gives now. Of two, the newer one stays, whichever is written last.
    pub fn keep(&self, dir: &Path, file: &'static str, what: impl FnOnce() -> Vec<u8>) {
        let (number, what) = {
            let mut next = lock(&self.next);
            *next += 1;
            (*next, what())
        };
        let (dir, last, waiting) = (dir.to_owned(), self.last.clone(), self.waiting.clone());
        waiting.send_modify(|n| *n += 1);
        let write = move || {
            let mut last = lock(&last);
            if number > *last {
                match write(&dir, file, &what) {
                    Ok(()) => *last = number,
                    Err(e) => tracing::warn!("could not save {file}: {e}"),
                }
            }
            drop(last);
            waiting.send_modify(|n| *n -= 1);
        };
        match tokio::runtime::Handle::try_current() {
            Ok(on) => drop(on.spawn_blocking(write)),
            Err(_) => write(),
        }
    }

    /// All that was said is in the file; or the disk takes longer than anybody waits.
    pub async fn settle(&self) {
        let mut waiting = self.waiting.subscribe();
        let done = waiting.wait_for(|n| *n == 0);
        let _ = tokio::time::timeout(Duration::from_secs(3), done).await;
    }
}

pub fn save(keeper: &Keeper, dir: &Path, saved: &Mutex<Saved>) {
    keeper.keep(dir, FILE, || {
        serde_json::to_vec_pretty(&*lock(saved)).unwrap_or_default()
    });
}

/// Written beside and moved into place, readable by this person only.
pub fn write(dir: &Path, file: &str, what: &[u8]) -> std::io::Result<()> {
    use std::io::Write;

    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(file).with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
    open.open(&tmp)?.write_all(what)?;
    std::fs::rename(&tmp, dir.join(file))
}
