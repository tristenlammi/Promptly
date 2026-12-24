//! Turns, items, queued messages and saved-point rows.

use pp_protocol::api::checkpoints::Checkpoint;
use pp_protocol::timeline::{InputPart, Item, ItemStatus, Turn};
use rusqlite::{params, OptionalExtension, Row};

use crate::codec::{from_json, from_name, json, name, opt_from_json, opt_json};
use crate::{Result, Store, StoreError};

const TURN_COLUMNS: &str =
    "id, thread_id, status, started_at, completed_at, checkpoint_before, checkpoint_after, \
     usage_json, error";
const ITEM_COLUMNS: &str =
    "id, thread_id, turn_id, seq, status, created_at, completed_at, parent_id, kind_json";

/// What tells a question the app keeps open for the person ([`pp_protocol::timeline::ASKED`]).
pub(crate) const ASKED_ITEM: &str = "(json_extract(kind_json, '$.type') = 'question' \
     AND json_extract(kind_json, '$.request_id') LIKE 'ask:%')";

/// A message sent while a turn was running, waiting to start.
#[derive(Debug, Clone, PartialEq)]
pub struct QueuedTurn {
    pub turn_id: String,
    pub thread_id: String,
    pub created_at: i64,
    pub input: Vec<InputPart>,
    /// It was waiting when the app last stopped: it starts only when the person sends it.
    pub held: bool,
}

/// A saved point as the engine keeps it: what the UI sees, and the hash of its files.
#[derive(Debug, Clone, PartialEq)]
pub struct CheckpointRow {
    pub checkpoint: Checkpoint,
    pub tree: String,
}

type RawTurn = (
    String,
    String,
    String,
    i64,
    Option<i64>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

fn read_turn(r: &Row<'_>) -> rusqlite::Result<RawTurn> {
    Ok((
        r.get(0)?,
        r.get(1)?,
        r.get(2)?,
        r.get(3)?,
        r.get(4)?,
        r.get(5)?,
        r.get(6)?,
        r.get(7)?,
        r.get(8)?,
    ))
}

fn turn(raw: RawTurn) -> Result<Turn> {
    let (id, thread_id, status, started_at, completed_at, before, after, usage, error) = raw;
    Ok(Turn {
        id,
        thread_id,
        status: from_name(&status)?,
        started_at,
        completed_at,
        checkpoint_before: before,
        checkpoint_after: after,
        usage: opt_from_json(usage)?,
        error,
    })
}

type RawItem = (
    String,
    String,
    String,
    u32,
    String,
    i64,
    Option<i64>,
    Option<String>,
    String,
);

fn read_item(r: &Row<'_>) -> rusqlite::Result<RawItem> {
    Ok((
        r.get(0)?,
        r.get(1)?,
        r.get(2)?,
        r.get(3)?,
        r.get(4)?,
        r.get(5)?,
        r.get(6)?,
        r.get(7)?,
        r.get(8)?,
    ))
}

fn item(raw: RawItem) -> Result<Item> {
    let (id, thread_id, turn_id, seq, status, created_at, completed_at, parent_id, kind) = raw;
    Ok(Item {
        id,
        thread_id,
        turn_id,
        seq,
        status: from_name(&status)?,
        created_at,
        completed_at,
        parent_id,
        kind: from_json(&kind)?,
    })
}

const CHECKPOINT_COLUMNS: &str =
    "id, thread_id, turn_id, label, created_at, tree, too_large_json, unreadable_json";

type RawCheckpoint = (
    String,
    String,
    Option<String>,
    String,
    i64,
    String,
    Option<String>,
    Option<String>,
);

fn read_checkpoint(r: &Row<'_>) -> rusqlite::Result<RawCheckpoint> {
    Ok((
        r.get(0)?,
        r.get(1)?,
        r.get(2)?,
        r.get(3)?,
        r.get(4)?,
        r.get(5)?,
        r.get(6)?,
        r.get(7)?,
    ))
}

fn checkpoint(raw: RawCheckpoint) -> Result<CheckpointRow> {
    let (id, thread_id, turn_id, label, created_at, tree, too_large, unreadable) = raw;
    Ok(CheckpointRow {
        checkpoint: Checkpoint {
            id,
            thread_id,
            turn_id,
            label,
            created_at,
            too_large: opt_from_json(too_large)?,
            unreadable: opt_from_json(unreadable)?,
        },
        tree,
    })
}

/// A list of left-out paths as a column: an empty list is kept as nothing.
fn listed(list: &Option<Vec<String>>) -> Result<Option<String>> {
    match list {
        Some(l) if !l.is_empty() => Ok(Some(json(l)?)),
        _ => Ok(None),
    }
}

impl Store {
    // ---- turns ----------------------------------------------------------------------------

    pub async fn insert_turn(&self, turn: &Turn) -> Result<()> {
        let t = turn.clone();
        self.call(move |c| {
            c.execute(
                &format!("INSERT INTO turns ({TURN_COLUMNS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)"),
                params![
                    t.id,
                    t.thread_id,
                    name(&t.status)?,
                    t.started_at,
                    t.completed_at,
                    t.checkpoint_before,
                    t.checkpoint_after,
                    opt_json(&t.usage)?,
                    t.error
                ],
            )?;
            Ok(())
        })
        .await
    }

    /// Write every field but the ids.
    pub async fn update_turn(&self, turn: &Turn) -> Result<()> {
        let t = turn.clone();
        self.call(move |c| {
            c.execute(
                "UPDATE turns SET status = ?2, started_at = ?3, completed_at = ?4,
                    checkpoint_before = ?5, checkpoint_after = ?6, usage_json = ?7, error = ?8
                 WHERE id = ?1",
                params![
                    t.id,
                    name(&t.status)?,
                    t.started_at,
                    t.completed_at,
                    t.checkpoint_before,
                    t.checkpoint_after,
                    opt_json(&t.usage)?,
                    t.error
                ],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn turn(&self, id: &str) -> Result<Option<Turn>> {
        let id = id.to_owned();
        self.call(move |c| {
            c.query_row(
                &format!("SELECT {TURN_COLUMNS} FROM turns WHERE id = ?1"),
                [id],
                read_turn,
            )
            .optional()?
            .map(turn)
            .transpose()
        })
        .await
    }

    /// How many turns each agent began since `since`, the busiest first.
    pub async fn turns_by_provider(&self, since: i64) -> Result<Vec<(String, u32)>> {
        self.call(move |c| {
            let mut stmt = c.prepare(
                "SELECT th.provider_id, COUNT(*) FROM turns t JOIN threads th ON th.id = t.thread_id
                 WHERE t.started_at >= ?1 GROUP BY th.provider_id ORDER BY COUNT(*) DESC",
            )?;
            let rows = stmt.query_map([since], |r| Ok((r.get(0)?, r.get(1)?)))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
        .await
    }

    /// The figures of each turn of a project's threads since a moment, by thread. `None` for
    /// a turn its agent gave none for.
    pub async fn usage_by_thread(
        &self,
        project_id: &str,
        since: i64,
    ) -> Result<std::collections::HashMap<String, Vec<Option<pp_protocol::Usage>>>> {
        let id = project_id.to_owned();
        self.call(move |c| {
            let mut stmt = c.prepare(
                "SELECT t.thread_id, t.usage_json FROM turns t JOIN threads th ON th.id = t.thread_id
                 WHERE th.project_id = ?1 AND t.started_at >= ?2",
            )?;
            let rows = stmt.query_map(params![id, since], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
            })?;
            let mut out: std::collections::HashMap<String, Vec<_>> = Default::default();
            for row in rows {
                let (thread, usage) = row?;
                out.entry(thread).or_default().push(opt_from_json(usage)?);
            }
            Ok(out)
        })
        .await
    }

    /// The last item of one kind in a thread (`kind` as it is written: "team_plan").
    pub async fn last_of_kind(&self, thread_id: &str, kind: &str) -> Result<Option<Item>> {
        let (id, kind) = (thread_id.to_owned(), kind.to_owned());
        self.call(move |c| {
            c.query_row(
                &format!(
                    "SELECT {ITEM_COLUMNS} FROM items
                     WHERE thread_id = ?1 AND json_extract(kind_json, '$.type') = ?2
                     ORDER BY rowid DESC LIMIT 1"
                ),
                params![id, kind],
                read_item,
            )
            .optional()?
            .map(item)
            .transpose()
        })
        .await
    }

    /// The questions of a thread that the app keeps open for the person, oldest first.
    pub async fn open_questions(&self, thread_id: &str) -> Result<Vec<Item>> {
        let id = thread_id.to_owned();
        let open = name(&ItemStatus::InProgress)?;
        self.call(move |c| {
            let mut stmt = c.prepare(&format!(
                "SELECT {ITEM_COLUMNS} FROM items
                 WHERE thread_id = ?1 AND status = ?2 AND {ASKED_ITEM} ORDER BY rowid"
            ))?;
            let rows = stmt.query_map(params![id, open], read_item)?;
            rows.map(|r| item(r?)).collect()
        })
        .await
    }

    /// A thread's turns, oldest first.
    pub async fn turns(&self, thread_id: &str) -> Result<Vec<Turn>> {
        let id = thread_id.to_owned();
        self.call(move |c| {
            let mut stmt = c.prepare(&format!(
                "SELECT {TURN_COLUMNS} FROM turns WHERE thread_id = ?1 ORDER BY rowid"
            ))?;
            let rows = stmt.query_map([id], read_turn)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(turn(row?)?);
            }
            Ok(out)
        })
        .await
    }

    /// Remove the turns that came after `turn_id` in its thread (and `turn_id` itself unless
    /// `keep_it`), with their items. Answers how many turns went.
    pub async fn delete_turns_after(&self, turn_id: &str, keep_it: bool) -> Result<usize> {
        let id = turn_id.to_owned();
        self.call(move |c| {
            let tx = c.transaction()?;
            let found: Option<(String, i64)> = tx
                .query_row(
                    "SELECT thread_id, rowid FROM turns WHERE id = ?1",
                    [&id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((thread_id, rowid)) = found else {
                return Ok(0);
            };
            let from = if keep_it { rowid + 1 } else { rowid };
            // Items go with their turn (ON DELETE CASCADE).
            let n = tx.execute(
                "DELETE FROM turns WHERE thread_id = ?1 AND rowid >= ?2",
                params![thread_id, from],
            )?;
            tx.commit()?;
            Ok(n)
        })
        .await
    }

    // ---- items ----------------------------------------------------------------------------

    /// Store a new item. Its `seq` is handed out here, in the same step, from the thread's
    /// counter (whatever `item.seq` said is replaced); the stored item is returned.
    pub async fn insert_item(&self, item: &Item) -> Result<Item> {
        let mut it = item.clone();
        self.call(move |c| {
            let tx = c.transaction()?;
            let seq: Option<u32> = tx
                .query_row(
                    "UPDATE threads SET next_seq = next_seq + 1 WHERE id = ?1
                     RETURNING next_seq - 1",
                    [&it.thread_id],
                    |r| r.get(0),
                )
                .optional()?;
            it.seq = seq.ok_or_else(|| {
                StoreError::Decode(format!("there is no thread {}", it.thread_id))
            })?;
            tx.execute(
                &format!("INSERT INTO items ({ITEM_COLUMNS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)"),
                params![
                    it.id,
                    it.thread_id,
                    it.turn_id,
                    it.seq,
                    name(&it.status)?,
                    it.created_at,
                    it.completed_at,
                    it.parent_id,
                    json(&it.kind)?
                ],
            )?;
            tx.commit()?;
            Ok(it)
        })
        .await
    }

    /// Write an item's status, times, parent and content. Its place does not change.
    pub async fn update_item(&self, item: &Item) -> Result<()> {
        let it = item.clone();
        self.call(move |c| {
            c.execute(
                "UPDATE items SET status = ?2, created_at = ?3, completed_at = ?4,
                    parent_id = ?5, kind_json = ?6 WHERE id = ?1",
                params![
                    it.id,
                    name(&it.status)?,
                    it.created_at,
                    it.completed_at,
                    it.parent_id,
                    json(&it.kind)?
                ],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn item(&self, id: &str) -> Result<Option<Item>> {
        let id = id.to_owned();
        self.call(move |c| {
            c.query_row(
                &format!("SELECT {ITEM_COLUMNS} FROM items WHERE id = ?1"),
                [id],
                read_item,
            )
            .optional()?
            .map(item)
            .transpose()
        })
        .await
    }

    /// A thread's items in `seq` order.
    pub async fn items(&self, thread_id: &str) -> Result<Vec<Item>> {
        let id = thread_id.to_owned();
        self.call(move |c| {
            let mut stmt = c.prepare(&format!(
                "SELECT {ITEM_COLUMNS} FROM items WHERE thread_id = ?1 ORDER BY seq"
            ))?;
            let rows = stmt.query_map([id], read_item)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(item(row?)?);
            }
            Ok(out)
        })
        .await
    }

    // ---- queued messages ------------------------------------------------------------------

    pub async fn push_queued(&self, queued: &QueuedTurn) -> Result<()> {
        let q = queued.clone();
        let input = json(&q.input)?;
        self.call(move |c| {
            c.execute(
                "INSERT INTO queued_turns (turn_id, thread_id, created_at, input_json, held)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![q.turn_id, q.thread_id, q.created_at, input, q.held],
            )?;
            Ok(())
        })
        .await
    }

    /// A thread's waiting messages, oldest first.
    pub async fn queued(&self, thread_id: &str) -> Result<Vec<QueuedTurn>> {
        let id = thread_id.to_owned();
        self.call(move |c| {
            let mut stmt = c.prepare(
                "SELECT turn_id, thread_id, created_at, input_json, held FROM queued_turns
                 WHERE thread_id = ?1 ORDER BY created_at, rowid",
            )?;
            let rows = stmt.query_map([id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, bool>(4)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (turn_id, thread_id, created_at, input, held) = row?;
                out.push(QueuedTurn {
                    turn_id,
                    thread_id,
                    created_at,
                    input: from_json(&input)?,
                    held,
                });
            }
            Ok(out)
        })
        .await
    }

    /// True if it was waiting.
    pub async fn remove_queued(&self, turn_id: &str) -> Result<bool> {
        let id = turn_id.to_owned();
        self.call(move |c| Ok(c.execute("DELETE FROM queued_turns WHERE turn_id = ?1", [id])? > 0))
            .await
    }

    /// A held message sent again: no longer held, and waiting from `now` (behind what waits
    /// already). True if it was held.
    pub async fn release_queued(&self, turn_id: &str, now: i64) -> Result<bool> {
        let id = turn_id.to_owned();
        self.call(move |c| {
            Ok(c.execute(
                "UPDATE queued_turns SET held = 0, created_at = ?2 WHERE turn_id = ?1 AND held = 1",
                params![id, now],
            )? > 0)
        })
        .await
    }

    /// Puts a waiting message at a place in the order (its `created_at`) and lets it go if
    /// it was held. True if it was there.
    pub async fn place_queued(&self, turn_id: &str, at: i64) -> Result<bool> {
        let id = turn_id.to_owned();
        self.call(move |c| {
            Ok(c.execute(
                "UPDATE queued_turns SET held = 0, created_at = ?2 WHERE turn_id = ?1",
                params![id, at],
            )? > 0)
        })
        .await
    }

    // ---- saved points ---------------------------------------------------------------------

    pub async fn insert_checkpoint(&self, row: &CheckpointRow) -> Result<()> {
        let r = row.clone();
        self.call(move |c| {
            c.execute(
                &format!(
                    "INSERT INTO checkpoints ({CHECKPOINT_COLUMNS})
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                     ON CONFLICT(thread_id, id) DO NOTHING"
                ),
                params![
                    r.checkpoint.id,
                    r.checkpoint.thread_id,
                    r.checkpoint.turn_id,
                    r.checkpoint.label,
                    r.checkpoint.created_at,
                    r.tree,
                    listed(&r.checkpoint.too_large)?,
                    listed(&r.checkpoint.unreadable)?
                ],
            )?;
            Ok(())
        })
        .await
    }

    /// One of the thread's saved points. The same saved point may belong to several threads
    /// that work in one folder; each has its own row.
    pub async fn checkpoint(&self, thread_id: &str, id: &str) -> Result<Option<CheckpointRow>> {
        let (thread_id, id) = (thread_id.to_owned(), id.to_owned());
        self.call(move |c| {
            c.query_row(
                &format!(
                    "SELECT {CHECKPOINT_COLUMNS} FROM checkpoints WHERE thread_id = ?1 AND id = ?2"
                ),
                [thread_id, id],
                read_checkpoint,
            )
            .optional()?
            .map(checkpoint)
            .transpose()
        })
        .await
    }

    /// A thread's saved points, oldest first.
    pub async fn checkpoints(&self, thread_id: &str) -> Result<Vec<Checkpoint>> {
        let id = thread_id.to_owned();
        self.call(move |c| {
            let mut stmt = c.prepare(&format!(
                "SELECT {CHECKPOINT_COLUMNS} FROM checkpoints
                 WHERE thread_id = ?1 ORDER BY created_at, rowid"
            ))?;
            let rows = stmt.query_map([id], read_checkpoint)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(checkpoint(row?)?.checkpoint);
            }
            Ok(out)
        })
        .await
    }

    /// Whether any saved point of the thread left files out.
    pub async fn left_out_before(&self, thread_id: &str) -> Result<bool> {
        let id = thread_id.to_owned();
        self.call(move |c| {
            Ok(c.query_row(
                "SELECT EXISTS (SELECT 1 FROM checkpoints WHERE thread_id = ?1
                    AND (too_large_json IS NOT NULL OR unreadable_json IS NOT NULL))",
                [id],
                |r| r.get::<_, bool>(0),
            )?)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{item_in, project, thread, turn_in};
    use pp_protocol::timeline::{ItemKind, ItemStatus, TurnStatus};

    async fn setup() -> Store {
        let store = Store::in_memory().unwrap();
        store.insert_project(&project("p", "/p", 1)).await.unwrap();
        store.insert_thread(&thread("t", "p")).await.unwrap();
        store
    }

    #[tokio::test]
    async fn items_get_their_seq_in_order() {
        let store = setup().await;
        store.insert_turn(&turn_in("u1", "t")).await.unwrap();
        let mut handles = Vec::new();
        for i in 0..20 {
            let store = store.clone();
            handles.push(tokio::spawn(async move {
                store
                    .insert_item(&item_in(&format!("i{i}"), "t", "u1"))
                    .await
                    .unwrap()
                    .seq
            }));
        }
        let mut seqs = Vec::new();
        for h in handles {
            seqs.push(h.await.unwrap());
        }
        seqs.sort();
        assert_eq!(seqs, (1..=20).collect::<Vec<u32>>());

        let mut first = store.item("i0").await.unwrap().unwrap();
        first.status = ItemStatus::Completed;
        first.completed_at = Some(9);
        first.kind = ItemKind::AssistantMessage {
            text: "grown".into(),
        };
        store.update_item(&first).await.unwrap();
        assert_eq!(store.item("i0").await.unwrap().unwrap(), first);
        let all = store.items("t").await.unwrap();
        assert_eq!(all.len(), 20);
        assert!(all.windows(2).all(|w| w[0].seq < w[1].seq));
        assert!(store
            .insert_item(&item_in("x", "nope", "u1"))
            .await
            .is_err());
    }

    #[tokio::test]
    async fn turns_update_and_rewind() {
        let store = setup().await;
        for id in ["u1", "u2", "u3"] {
            store.insert_turn(&turn_in(id, "t")).await.unwrap();
            store
                .insert_item(&item_in(&format!("{id}-a"), "t", id))
                .await
                .unwrap();
        }
        let mut u1 = store.turn("u1").await.unwrap().unwrap();
        u1.status = TurnStatus::Completed;
        u1.error = Some("x".into());
        u1.checkpoint_before = Some("c1".into());
        store.update_turn(&u1).await.unwrap();
        assert_eq!(store.turn("u1").await.unwrap().unwrap(), u1);

        assert_eq!(store.delete_turns_after("u2", true).await.unwrap(), 1);
        assert_eq!(store.turns("t").await.unwrap().len(), 2);
        assert_eq!(store.delete_turns_after("u2", false).await.unwrap(), 1);
        let left: Vec<_> = store
            .items("t")
            .await
            .unwrap()
            .into_iter()
            .map(|i| i.id)
            .collect();
        assert_eq!(left, ["u1-a"]);
        // The counter is never reused.
        let next = store.insert_item(&item_in("n", "t", "u1")).await.unwrap();
        assert_eq!(next.seq, 4);
    }

    #[tokio::test]
    async fn queue_in_order() {
        let store = setup().await;
        for (i, id) in ["q1", "q2"].iter().enumerate() {
            store
                .push_queued(&QueuedTurn {
                    turn_id: id.to_string(),
                    thread_id: "t".into(),
                    created_at: i as i64,
                    input: vec![InputPart::Text {
                        text: id.to_string(),
                    }],
                    held: i == 0,
                })
                .await
                .unwrap();
        }
        let q = store.queued("t").await.unwrap();
        assert_eq!(q.len(), 2);
        assert_eq!(q[0].turn_id, "q1");
        assert!(q[0].held && !q[1].held);
        // Sent again: no longer held, and now behind q2.
        assert!(store.release_queued("q1", 10).await.unwrap());
        assert!(!store.release_queued("q1", 11).await.unwrap());
        let q = store.queued("t").await.unwrap();
        assert_eq!(q[0].turn_id, "q2");
        assert!(!q[1].held);
        assert!(store.remove_queued("q1").await.unwrap());
        assert!(!store.remove_queued("q1").await.unwrap());
        assert_eq!(store.queued("t").await.unwrap()[0].turn_id, "q2");
    }

    #[tokio::test]
    async fn checkpoint_rows() {
        let store = setup().await;
        let row = CheckpointRow {
            checkpoint: Checkpoint {
                id: "c1".into(),
                thread_id: "t".into(),
                turn_id: Some("u1".into()),
                label: "Before".into(),
                created_at: 3,
                too_large: None,
                unreadable: Some(vec![]),
            },
            tree: "abc".into(),
        };
        store.insert_checkpoint(&row).await.unwrap();
        store.insert_checkpoint(&row).await.unwrap();
        let mut back = row.clone();
        back.checkpoint.unreadable = None; // an empty list is kept as nothing
        assert_eq!(store.checkpoint("t", "c1").await.unwrap().unwrap(), back);
        assert_eq!(
            store.checkpoints("t").await.unwrap(),
            vec![back.checkpoint.clone()]
        );
        assert!(!store.left_out_before("t").await.unwrap());

        // The same saved point, for another thread in the same folder: a row of its own.
        store.insert_thread(&thread("t2", "p")).await.unwrap();
        let mut other = row.clone();
        other.checkpoint.thread_id = "t2".into();
        other.checkpoint.label = "Theirs".into();
        store.insert_checkpoint(&other).await.unwrap();
        assert_eq!(store.checkpoint("t", "c1").await.unwrap().unwrap(), back);
        let theirs = store.checkpoint("t2", "c1").await.unwrap().unwrap();
        assert_eq!(theirs.checkpoint.label, "Theirs");
        assert!(store.checkpoint("t2", "nope").await.unwrap().is_none());

        let mut big = row.clone();
        big.checkpoint.id = "c2".into();
        big.checkpoint.too_large = Some(vec!["big.bin".into()]);
        store.insert_checkpoint(&big).await.unwrap();
        let got = store.checkpoint("t", "c2").await.unwrap().unwrap();
        assert_eq!(got.checkpoint.too_large, Some(vec!["big.bin".to_owned()]));
        assert!(store.left_out_before("t").await.unwrap());
    }
}
