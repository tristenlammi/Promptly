//! Which threads have an agent session open, so their number stays bounded.
//!
//! Each actor says when it opens a session ([`LiveSessions::opened`]), when it uses it and
//! when it closes it. When one too many are open, the idle one used least recently is told to
//! close (`Cmd::Evict`). A session with a turn running is never chosen.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use tokio::sync::mpsc;

use crate::actor::Cmd;

struct Entry {
    last_used: Instant,
    busy: bool,
    tx: mpsc::Sender<Cmd>,
}

pub struct LiveSessions {
    max: usize,
    map: Mutex<HashMap<String, Entry>>,
}

impl LiveSessions {
    pub fn new(max: usize) -> Self {
        Self {
            max: max.max(1),
            map: Mutex::new(HashMap::new()),
        }
    }

    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        self.map.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// `thread_id` opened a session (or is about to): it counts as busy and just used. Asks
    /// the least recently used idle ones to close while there are too many.
    pub fn opened(&self, thread_id: &str, tx: mpsc::Sender<Cmd>) {
        let mut map = self.map();
        map.insert(
            thread_id.to_owned(),
            Entry {
                last_used: Instant::now(),
                busy: true,
                tx,
            },
        );
        while map.len() > self.max {
            let victim = map
                .iter()
                .filter(|(id, e)| !e.busy && id.as_str() != thread_id)
                .min_by_key(|(_, e)| e.last_used)
                .map(|(id, _)| id.clone());
            let Some(victim) = victim else {
                tracing::debug!("{} sessions open, none idle to close", map.len());
                break;
            };
            if let Some(entry) = map.remove(&victim) {
                tracing::info!("closing the idle session of thread {victim}: too many open");
                // A full queue means the actor is busy; it is then not idle either.
                let _ = entry.tx.try_send(Cmd::Evict);
            }
        }
    }

    /// The session was used; `busy` while a turn runs.
    pub fn used(&self, thread_id: &str, busy: bool) {
        if let Some(e) = self.map().get_mut(thread_id) {
            e.last_used = Instant::now();
            e.busy = busy;
        }
    }

    pub fn closed(&self, thread_id: &str) {
        self.map().remove(thread_id);
    }

    /// The threads with a session open, and whether a turn runs in each.
    pub fn open(&self) -> Vec<(String, bool)> {
        self.map()
            .iter()
            .map(|(id, e)| (id.clone(), e.busy))
            .collect()
    }

    /// Have an idle session close. The thread opens another when it is next used.
    pub fn close_idle(&self, thread_id: &str) {
        if let Some(e) = self.map().get(thread_id).filter(|e| !e.busy) {
            let _ = e.tx.try_send(Cmd::Evict);
        }
    }

    pub fn count(&self) -> usize {
        self.map().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_idle_one_used_longest_ago_goes() {
        let live = LiveSessions::new(2);
        let (a_tx, mut a_rx) = mpsc::channel(4);
        let (b_tx, mut b_rx) = mpsc::channel(4);
        let (c_tx, mut c_rx) = mpsc::channel(4);
        live.opened("a", a_tx);
        live.used("a", false);
        live.opened("b", b_tx);
        live.used("b", false);
        live.used("a", false); // a used more recently than b
        live.opened("c", c_tx);
        assert!(matches!(b_rx.try_recv(), Ok(Cmd::Evict)));
        assert!(a_rx.try_recv().is_err());
        assert!(c_rx.try_recv().is_err());
        assert_eq!(live.count(), 2);

        // All busy: nobody is closed, the limit is exceeded for a while.
        live.used("a", true);
        let (d_tx, _d_rx) = mpsc::channel(4);
        live.opened("d", d_tx);
        assert_eq!(live.count(), 3);
        assert!(a_rx.try_recv().is_err());
        live.closed("d");
        assert_eq!(live.count(), 2);
    }
}
