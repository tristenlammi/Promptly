//! What is left over when the app last stopped without finishing its work.

use pp_protocol::api::threads::ThreadStatus;
use pp_protocol::timeline::{ItemStatus, TurnStatus};
use rusqlite::params;

use crate::codec::name;
use crate::timeline::ASKED_ITEM;
use crate::{Result, Store};

/// How many rows the startup sweep changed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Swept {
    pub turns: usize,
    pub items: usize,
    pub threads: usize,
    /// Waiting messages that are now held (see [`crate::QueuedTurn::held`]).
    pub held: usize,
    /// The threads that were at work (or waiting for the person) when the app stopped.
    pub cut_off: Vec<String>,
}

impl Store {
    /// Run once at start, before anything else: turns left `Running` become `Interrupted`,
    /// items left `InProgress` become `Cancelled`, threads left `Running` or `NeedsYou` become
    /// `Idle`. Everything changed gets `now` as its end time. Messages still waiting are
    /// held: none starts on its own without the person there to see it.
    pub async fn sweep(&self, now: i64) -> Result<Swept> {
        self.call(move |c| {
            let tx = c.transaction()?;
            let turns = tx.execute(
                "UPDATE turns SET status = ?1, completed_at = COALESCE(completed_at, ?3)
                 WHERE status = ?2",
                params![
                    name(&TurnStatus::Interrupted)?,
                    name(&TurnStatus::Running)?,
                    now
                ],
            )?;
            let items = tx.execute(
                // A question the app keeps open for the person outlives any turn.
                &format!(
                    "UPDATE items SET status = ?1, completed_at = COALESCE(completed_at, ?3)
                     WHERE status = ?2 AND NOT {ASKED_ITEM}"
                ),
                params![
                    name(&ItemStatus::Cancelled)?,
                    name(&ItemStatus::InProgress)?,
                    now
                ],
            )?;
            let cut_off = {
                let mut stmt = tx.prepare("SELECT id FROM threads WHERE status IN (?1, ?2)")?;
                let rows = stmt.query_map(
                    params![
                        name(&ThreadStatus::Running)?,
                        name(&ThreadStatus::NeedsYou)?
                    ],
                    |r| r.get::<_, String>(0),
                )?;
                rows.collect::<rusqlite::Result<Vec<String>>>()?
            };
            let threads = tx.execute(
                "UPDATE threads SET status = ?1 WHERE status IN (?2, ?3)",
                params![
                    name(&ThreadStatus::Idle)?,
                    name(&ThreadStatus::Running)?,
                    name(&ThreadStatus::NeedsYou)?
                ],
            )?;
            let held = tx.execute("UPDATE queued_turns SET held = 1 WHERE held = 0", [])?;
            tx.commit()?;
            Ok(Swept {
                turns,
                items,
                threads,
                held,
                cut_off,
            })
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{item_in, project, thread, turn_in};

    #[tokio::test]
    async fn leftovers_are_put_to_rest() {
        let store = Store::in_memory().unwrap();
        store.insert_project(&project("p", "/p", 1)).await.unwrap();
        let mut t = thread("t", "p");
        t.status = ThreadStatus::NeedsYou;
        store.insert_thread(&t).await.unwrap();
        let mut f = thread("f", "p");
        f.status = ThreadStatus::Failed;
        store.insert_thread(&f).await.unwrap();
        store.insert_turn(&turn_in("u", "t")).await.unwrap();
        store.insert_item(&item_in("i", "t", "u")).await.unwrap();
        store
            .push_queued(&crate::QueuedTurn {
                turn_id: "q".into(),
                thread_id: "t".into(),
                created_at: 5,
                input: vec![],
                held: false,
            })
            .await
            .unwrap();

        let swept = store.sweep(77).await.unwrap();
        assert_eq!(
            swept,
            Swept {
                turns: 1,
                items: 1,
                threads: 1,
                held: 1,
                cut_off: vec!["t".to_owned()],
            }
        );
        assert!(store.queued("t").await.unwrap()[0].held);
        let turn = store.turn("u").await.unwrap().unwrap();
        assert_eq!(turn.status, TurnStatus::Interrupted);
        assert_eq!(turn.completed_at, Some(77));
        let item = store.item("i").await.unwrap().unwrap();
        assert_eq!(item.status, ItemStatus::Cancelled);
        assert_eq!(
            store.thread("t").await.unwrap().unwrap().status,
            ThreadStatus::Idle
        );
        assert_eq!(
            store.thread("f").await.unwrap().unwrap().status,
            ThreadStatus::Failed,
            "a failed thread stays failed"
        );
        assert_eq!(store.sweep(78).await.unwrap(), Swept::default());
    }
}
