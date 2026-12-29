//! Threads, and the two things about one that the protocol does not carry: the provider's
//! resume token and the next item number.

use pp_protocol::api::threads::{Thread, ThreadWorkspace};
use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::codec::{from_name, name, opt_from_json, opt_from_name, opt_json, opt_name};
use crate::{Result, Store};

/// What a chat is called until its first message names it. The engine's `DEFAULT_TITLE`.
pub const DEFAULT_TITLE: &str = "New chat";
/// And what it was up to 0.10: kept so in the database, and read as the name of today.
const OLD_TITLE: &str = "New thread";

const COLUMNS: &str = "id, project_id, title, status, provider_id, model, effort, mode, access, \
                       workspace_kind, workspace_path, branch, base_branch, created_at, \
                       updated_at, archived, unread, usage_json, preview, side_of, goal_json, helper_json, \
                       waits_for";

/// The raw row; enums and JSON are decoded by [`Raw::decode`] so a bad value is an error,
/// not a panic.
struct Raw {
    id: String,
    project_id: String,
    title: String,
    status: String,
    provider_id: String,
    model: Option<String>,
    effort: Option<String>,
    mode: String,
    access: String,
    workspace_kind: String,
    workspace_path: String,
    branch: Option<String>,
    base_branch: Option<String>,
    created_at: i64,
    updated_at: i64,
    archived: bool,
    unread: bool,
    usage: Option<String>,
    preview: Option<String>,
    side_of: Option<String>,
    goal: Option<String>,
    helper: Option<String>,
    waits_for: Option<String>,
}

fn read(r: &Row<'_>) -> rusqlite::Result<Raw> {
    Ok(Raw {
        id: r.get(0)?,
        project_id: r.get(1)?,
        title: r.get(2)?,
        status: r.get(3)?,
        provider_id: r.get(4)?,
        model: r.get(5)?,
        effort: r.get(6)?,
        mode: r.get(7)?,
        access: r.get(8)?,
        workspace_kind: r.get(9)?,
        workspace_path: r.get(10)?,
        branch: r.get(11)?,
        base_branch: r.get(12)?,
        created_at: r.get(13)?,
        updated_at: r.get(14)?,
        archived: r.get(15)?,
        unread: r.get(16)?,
        usage: r.get(17)?,
        preview: r.get(18)?,
        side_of: r.get(19)?,
        goal: r.get(20)?,
        helper: r.get(21)?,
        waits_for: r.get(22)?,
    })
}

impl Raw {
    fn decode(self) -> Result<Thread> {
        Ok(Thread {
            id: self.id,
            project_id: self.project_id,
            title: if self.title == OLD_TITLE {
                DEFAULT_TITLE.to_owned()
            } else {
                self.title
            },
            status: from_name(&self.status)?,
            provider_id: self.provider_id,
            model: self.model,
            effort: opt_from_name(self.effort)?,
            mode: from_name(&self.mode)?,
            access: from_name(&self.access)?,
            workspace: ThreadWorkspace {
                kind: from_name(&self.workspace_kind)?,
                path: self.workspace_path,
                branch: self.branch,
                base_branch: self.base_branch,
            },
            created_at: self.created_at,
            updated_at: self.updated_at,
            archived: self.archived,
            unread: self.unread,
            usage: opt_from_json(self.usage)?,
            preview: self.preview,
            side_of: self.side_of,
            goal: opt_from_json(self.goal)?,
            helper: opt_from_json(self.helper)?,
            waits_for: opt_from_name(self.waits_for)?,
        })
    }
}

pub(crate) fn get(c: &Connection, id: &str) -> Result<Option<Thread>> {
    c.query_row(
        &format!("SELECT {COLUMNS} FROM threads WHERE id = ?1"),
        [id],
        read,
    )
    .optional()?
    .map(Raw::decode)
    .transpose()
}

/// Write every field the protocol carries.
pub(crate) fn write(c: &Connection, t: &Thread) -> Result<()> {
    c.execute(
        "UPDATE threads SET project_id = ?2, title = ?3, status = ?4, provider_id = ?5,
            model = ?6, effort = ?7, mode = ?8, access = ?9, workspace_kind = ?10,
            workspace_path = ?11, branch = ?12, base_branch = ?13, created_at = ?14,
            updated_at = ?15, archived = ?16, unread = ?17, usage_json = ?18, preview = ?19,
            side_of = ?20, goal_json = ?21, helper_json = ?22, helper_of = ?23,
            waits_for = ?24
         WHERE id = ?1",
        params![
            t.id,
            t.project_id,
            t.title,
            name(&t.status)?,
            t.provider_id,
            t.model,
            opt_name(&t.effort)?,
            name(&t.mode)?,
            name(&t.access)?,
            name(&t.workspace.kind)?,
            t.workspace.path,
            t.workspace.branch,
            t.workspace.base_branch,
            t.created_at,
            t.updated_at,
            t.archived,
            t.unread,
            opt_json(&t.usage)?,
            t.preview,
            t.side_of,
            opt_json(&t.goal)?,
            opt_json(&t.helper)?,
            t.helper.as_ref().map(|h| h.of.clone()),
            opt_name(&t.waits_for)?,
        ],
    )?;
    Ok(())
}

impl Store {
    pub async fn insert_thread(&self, thread: &Thread) -> Result<()> {
        let t = thread.clone();
        self.call(move |c| {
            let tx = c.transaction()?;
            tx.execute(
                "INSERT INTO threads (id, project_id, title, status, provider_id, mode, access,
                    workspace_kind, workspace_path, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    t.id,
                    t.project_id,
                    t.title,
                    name(&t.status)?,
                    t.provider_id,
                    name(&t.mode)?,
                    name(&t.access)?,
                    name(&t.workspace.kind)?,
                    t.workspace.path,
                    t.created_at,
                    t.updated_at
                ],
            )?;
            write(&tx, &t)?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    pub async fn thread(&self, id: &str) -> Result<Option<Thread>> {
        let id = id.to_owned();
        self.call(move |c| get(c, &id)).await
    }

    /// Threads, the one changed most recently first. `project_id: None` for every project.
    pub async fn threads(
        &self,
        project_id: Option<&str>,
        include_archived: bool,
    ) -> Result<Vec<Thread>> {
        let project_id = project_id.map(str::to_owned);
        self.call(move |c| {
            let mut stmt = c.prepare(&format!(
                "SELECT {COLUMNS} FROM threads
                 WHERE (?1 IS NULL OR project_id = ?1) AND (?2 OR archived = 0)
                 ORDER BY updated_at DESC, rowid DESC"
            ))?;
            let rows = stmt.query_map(params![project_id, include_archived], read)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?.decode()?);
            }
            Ok(out)
        })
        .await
    }

    /// Change a thread in one step: `change` gets the stored thread and what it leaves is
    /// written back. `None` if there is no such thread.
    pub async fn update_thread<F>(&self, id: &str, change: F) -> Result<Option<Thread>>
    where
        F: FnOnce(&mut Thread) + Send + 'static,
    {
        let id = id.to_owned();
        self.call(move |c| {
            let tx = c.transaction()?;
            let Some(mut t) = get(&tx, &id)? else {
                return Ok(None);
            };
            change(&mut t);
            write(&tx, &t)?;
            tx.commit()?;
            Ok(Some(t))
        })
        .await
    }

    /// True if it was there. Its turns, items, queued messages and saved-point rows go too.
    pub async fn delete_thread(&self, id: &str) -> Result<bool> {
        let id = id.to_owned();
        self.call(move |c| Ok(c.execute("DELETE FROM threads WHERE id = ?1", [id])? > 0))
            .await
    }

    /// The runs of helpers a thread's agent handed work to, the oldest first.
    pub async fn helper_threads(&self, parent_id: &str) -> Result<Vec<Thread>> {
        let id = parent_id.to_owned();
        self.call(move |c| {
            let mut stmt = c.prepare(&format!(
                "SELECT {COLUMNS} FROM threads WHERE helper_of = ?1
                 ORDER BY created_at, rowid"
            ))?;
            let rows = stmt.query_map([id], read)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?.decode()?);
            }
            Ok(out)
        })
        .await
    }

    /// The side chats of a thread, the newest first.
    pub async fn side_threads(&self, parent_id: &str) -> Result<Vec<Thread>> {
        let id = parent_id.to_owned();
        self.call(move |c| {
            let mut stmt = c.prepare(&format!(
                "SELECT {COLUMNS} FROM threads WHERE side_of = ?1
                 ORDER BY created_at DESC, rowid DESC"
            ))?;
            let rows = stmt.query_map([id], read)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?.decode()?);
            }
            Ok(out)
        })
        .await
    }

    pub async fn resume_token(&self, thread_id: &str) -> Result<Option<String>> {
        let id = thread_id.to_owned();
        self.call(move |c| {
            Ok(c.query_row(
                "SELECT resume_token FROM threads WHERE id = ?1",
                [id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten())
        })
        .await
    }

    /// `None` clears it: the next session starts a new conversation.
    pub async fn set_resume_token(&self, thread_id: &str, token: Option<String>) -> Result<()> {
        let id = thread_id.to_owned();
        self.call(move |c| {
            c.execute(
                "UPDATE threads SET resume_token = ?2 WHERE id = ?1",
                params![id, token],
            )?;
            Ok(())
        })
        .await
    }

    /// The place in the resume token's session that the next session starts from, when it
    /// is not the session's end (a fork, or a conversation taken back to an earlier turn).
    pub async fn resume_at(&self, thread_id: &str) -> Result<Option<String>> {
        let id = thread_id.to_owned();
        self.call(move |c| {
            Ok(
                c.query_row("SELECT resume_at FROM threads WHERE id = ?1", [id], |r| {
                    r.get::<_, Option<String>>(0)
                })
                .optional()?
                .flatten(),
            )
        })
        .await
    }

    pub async fn set_resume_at(&self, thread_id: &str, mark: Option<String>) -> Result<()> {
        let id = thread_id.to_owned();
        self.call(move |c| {
            c.execute(
                "UPDATE threads SET resume_at = ?2 WHERE id = ?1",
                params![id, mark],
            )?;
            Ok(())
        })
        .await
    }

    /// What a thread's agent is still to be told with the person's next message (helpers'
    /// work it was not there for), oldest first.
    pub async fn told(&self, thread_id: &str) -> Result<Vec<String>> {
        let id = thread_id.to_owned();
        let raw: Option<String> = self
            .call(move |c| {
                Ok(
                    c.query_row("SELECT told_json FROM threads WHERE id = ?1", [id], |r| {
                        r.get(0)
                    })
                    .optional()?
                    .flatten(),
                )
            })
            .await?;
        Ok(opt_from_json(raw)?.unwrap_or_default())
    }

    /// The threads that have something kept for their agent (see [`Store::told`]).
    pub async fn threads_with_told(&self) -> Result<Vec<String>> {
        self.call(move |c| {
            let mut stmt = c.prepare("SELECT id FROM threads WHERE told_json IS NOT NULL")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })
        .await
    }

    pub async fn set_told(&self, thread_id: &str, told: &[String]) -> Result<()> {
        let id = thread_id.to_owned();
        let raw = if told.is_empty() {
            None
        } else {
            Some(crate::codec::json(&told)?)
        };
        self.call(move |c| {
            c.execute(
                "UPDATE threads SET told_json = ?2 WHERE id = ?1",
                params![id, raw],
            )?;
            Ok(())
        })
        .await
    }

    /// What the team of a thread may do without asking (the person's "always, for the
    /// team" answers), oldest first. See the engine's `grants`.
    pub async fn grants(&self, thread_id: &str) -> Result<Vec<String>> {
        let id = thread_id.to_owned();
        let raw: Option<String> = self
            .call(move |c| {
                Ok(
                    c.query_row("SELECT grants_json FROM threads WHERE id = ?1", [id], |r| {
                        r.get(0)
                    })
                    .optional()?
                    .flatten(),
                )
            })
            .await?;
        Ok(opt_from_json(raw)?.unwrap_or_default())
    }

    pub async fn set_grants(&self, thread_id: &str, grants: &[String]) -> Result<()> {
        let id = thread_id.to_owned();
        let raw = if grants.is_empty() {
            None
        } else {
            Some(crate::codec::json(&grants)?)
        };
        self.call(move |c| {
            c.execute(
                "UPDATE threads SET grants_json = ?2 WHERE id = ?1",
                params![id, raw],
            )?;
            Ok(())
        })
        .await
    }

    /// Where the conversation can be picked up again after this turn: the agent's session
    /// and a place in it.
    pub async fn set_turn_mark(&self, turn_id: &str, session: &str, mark: &str) -> Result<()> {
        let (id, session, mark) = (turn_id.to_owned(), session.to_owned(), mark.to_owned());
        self.call(move |c| {
            c.execute(
                "UPDATE turns SET resume_session = ?2, resume_mark = ?3 WHERE id = ?1",
                params![id, session, mark],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn turn_mark(&self, turn_id: &str) -> Result<Option<(String, String)>> {
        let id = turn_id.to_owned();
        self.call(move |c| {
            Ok(c.query_row(
                "SELECT resume_session, resume_mark FROM turns WHERE id = ?1",
                [id],
                |r| {
                    Ok((
                        r.get::<_, Option<String>>(0)?,
                        r.get::<_, Option<String>>(1)?,
                    ))
                },
            )
            .optional()?
            .and_then(|(s, m)| s.zip(m)))
        })
        .await
    }

    /// Copy a thread's turns and items, up to and including `upto_turn`, into the (empty)
    /// thread `to`, as a fork's own history. Ids are new (`new_id` makes each one); saved
    /// points are not carried, they belong to the first thread. Returns how many turns went.
    pub async fn copy_history(
        &self,
        from: &str,
        to: &str,
        upto_turn: &str,
        new_id: fn() -> String,
    ) -> Result<usize> {
        let (from, to, upto) = (from.to_owned(), to.to_owned(), upto_turn.to_owned());
        self.call(move |c| {
            let tx = c.transaction()?;
            let turns: Vec<(String, String, i64, Option<i64>, Option<String>, Option<String>)> = {
                let mut q = tx.prepare(
                    "SELECT id, status, started_at, completed_at, usage_json, error FROM turns
                     WHERE thread_id = ?1 ORDER BY started_at, rowid",
                )?;
                let rows = q.query_map([&from], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
                })?;
                rows.collect::<rusqlite::Result<_>>()?
            };
            let mut ids = std::collections::HashMap::new();
            let mut copied = 0;
            for (id, status, started, completed, usage, error) in &turns {
                let fresh = new_id();
                tx.execute(
                    "INSERT INTO turns (id, thread_id, status, started_at, completed_at, usage_json, error)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![fresh, to, status, started, completed, usage, error],
                )?;
                ids.insert(id.clone(), fresh);
                copied += 1;
                if *id == upto {
                    break;
                }
            }
            let items: Vec<(String, String, i64, String, i64, Option<i64>, Option<String>, String)> = {
                let mut q = tx.prepare(
                    "SELECT id, turn_id, seq, status, created_at, completed_at, parent_id, kind_json
                     FROM items WHERE thread_id = ?1 ORDER BY seq",
                )?;
                let rows = q.query_map([&from], |r| {
                    Ok((
                        r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?,
                        r.get(7)?,
                    ))
                })?;
                rows.collect::<rusqlite::Result<_>>()?
            };
            let mut item_ids = std::collections::HashMap::new();
            let mut next = 1i64;
            for (id, turn_id, _seq, status, created, completed, parent, kind) in &items {
                let Some(turn) = ids.get(turn_id) else {
                    continue;
                };
                let fresh = new_id();
                let parent = parent.as_ref().and_then(|p| item_ids.get(p).cloned());
                tx.execute(
                    "INSERT INTO items (id, thread_id, turn_id, seq, status, created_at, completed_at, parent_id, kind_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![fresh, to, turn, next, status, created, completed, parent, kind],
                )?;
                item_ids.insert(id.clone(), fresh);
                next += 1;
            }
            tx.execute(
                "UPDATE threads SET next_seq = ?2 WHERE id = ?1",
                params![to, next],
            )?;
            tx.commit()?;
            Ok(copied)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::{DEFAULT_TITLE, OLD_TITLE};
    use crate::testutil::{project, thread};
    use crate::Store;
    use pp_protocol::api::threads::ThreadStatus;
    use pp_protocol::{Effort, Usage};

    #[tokio::test]
    async fn crud_list_and_resume_token() {
        let store = Store::in_memory().unwrap();
        store.insert_project(&project("p", "/p", 1)).await.unwrap();
        store.insert_project(&project("q", "/q", 1)).await.unwrap();
        let mut a = thread("a", "p");
        a.effort = Some(Effort::High);
        a.usage = Some(Usage {
            input_tokens: Some(5),
            ..Default::default()
        });
        store.insert_thread(&a).await.unwrap();
        assert_eq!(store.thread("a").await.unwrap().unwrap(), a);
        let mut b = thread("b", "p");
        b.updated_at = 50;
        store.insert_thread(&b).await.unwrap();
        let mut c = thread("c", "q");
        c.archived = true;
        store.insert_thread(&c).await.unwrap();

        let ids = |v: Vec<pp_protocol::api::threads::Thread>| {
            v.into_iter().map(|t| t.id).collect::<Vec<_>>()
        };
        assert_eq!(
            ids(store.threads(Some("p"), false).await.unwrap()),
            ["b", "a"]
        );
        assert_eq!(ids(store.threads(None, false).await.unwrap()), ["b", "a"]);
        assert_eq!(store.threads(None, true).await.unwrap().len(), 3);

        let t = store
            .update_thread("a", |t| {
                t.status = ThreadStatus::NeedsYou;
                t.title = "New".into();
            })
            .await
            .unwrap()
            .unwrap();
        assert_eq!(store.thread("a").await.unwrap().unwrap(), t);

        assert_eq!(store.resume_token("a").await.unwrap(), None);
        store
            .set_resume_token("a", Some("r1".into()))
            .await
            .unwrap();
        assert_eq!(
            store.resume_token("a").await.unwrap().as_deref(),
            Some("r1")
        );
        store.set_resume_token("a", None).await.unwrap();
        assert_eq!(store.resume_token("a").await.unwrap(), None);

        assert!(store.delete_thread("a").await.unwrap());
        assert!(store.thread("a").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_chat_without_a_name_has_the_one_of_today() {
        let store = Store::in_memory().unwrap();
        store.insert_project(&project("p", "/p", 1)).await.unwrap();
        for (id, title) in [("a", OLD_TITLE), ("b", "New thread of wool")] {
            let mut t = thread(id, "p");
            t.title = title.into();
            store.insert_thread(&t).await.unwrap();
        }
        assert_eq!(
            store.thread("a").await.unwrap().unwrap().title,
            DEFAULT_TITLE
        );
        assert_eq!(
            store.thread("b").await.unwrap().unwrap().title,
            "New thread of wool"
        );
    }
}
