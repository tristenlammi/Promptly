//! The engine's database: settings, projects, threads, turns, items, queued messages and
//! saved points.
//!
//! One SQLite file, `<data_dir>/app.db`, in WAL mode with foreign keys on. The schema is in
//! `migrations/`, applied in order and recorded in `PRAGMA user_version`.
//!
//! [`Store`] is cheap to clone. Every method is async and does its work on a blocking thread
//! (`spawn_blocking`), so nothing here ever blocks the runtime. It reads and writes the
//! protocol's own types; what the protocol does not carry (a thread's resume token, the next
//! item number) has its own methods.

mod codec;
mod issues;
mod jobs;
mod projects;
mod settings;
mod sweep;
mod threads;
mod timeline;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use pp_protocol::ApiError;
use rusqlite::Connection;

pub use sweep::Swept;
pub use threads::DEFAULT_TITLE;
pub use timeline::{CheckpointRow, QueuedTurn};

/// The schema, applied in order to a new database and recorded in `PRAGMA user_version`.
pub const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/0001_init.sql"),
    include_str!("../migrations/0002_held_and_left_out.sql"),
    include_str!("../migrations/0003_side_chats.sql"),
    include_str!("../migrations/0004_goals.sql"),
    include_str!("../migrations/0005_marks.sql"),
    include_str!("../migrations/0006_rules.sql"),
    include_str!("../migrations/0007_team.sql"),
    include_str!("../migrations/0008_hooks.sql"),
    include_str!("../migrations/0009_told.sql"),
    include_str!("../migrations/0010_grants.sql"),
    include_str!("../migrations/0011_setup.sql"),
    include_str!("../migrations/0012_issues.sql"),
    include_str!("../migrations/0013_jobs.sql"),
    include_str!("../migrations/0014_waits_for.sql"),
];

/// The database file's name inside the data folder.
pub const FILE_NAME: &str = "app.db";

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("The database could not be used: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("Something in the database could not be read: {0}")]
    Decode(String),
    #[error("The database could not be opened: {0}")]
    Open(String),
    #[error("The database stopped working: {0}")]
    Task(String),
}

pub type Result<T> = std::result::Result<T, StoreError>;

impl From<StoreError> for ApiError {
    fn from(e: StoreError) -> Self {
        tracing::error!("store: {e}");
        ApiError::internal(e.to_string())
    }
}

/// The database. Clone it freely: every clone shares one connection.
#[derive(Clone)]
pub struct Store {
    conn: Arc<Mutex<Connection>>,
    path: Option<PathBuf>,
}

impl Store {
    /// Open (or make) `<data_dir>/app.db` and bring its schema up to date. Makes `data_dir`
    /// if it is missing.
    pub async fn open(data_dir: &Path) -> Result<Self> {
        let dir = data_dir.to_path_buf();
        let (conn, path) = tokio::task::spawn_blocking(move || -> Result<_> {
            std::fs::create_dir_all(&dir).map_err(|e| StoreError::Open(e.to_string()))?;
            let path = dir.join(FILE_NAME);
            let conn = Connection::open(&path)?;
            prepare(&conn, true)?;
            Ok((conn, path))
        })
        .await
        .map_err(|e| StoreError::Task(e.to_string()))??;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            path: Some(path),
        })
    }

    /// A database that lives in memory only and is gone when the last clone is dropped. For
    /// tests.
    pub fn in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        prepare(&conn, false)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            path: None,
        })
    }

    /// The file it is kept in; `None` in memory.
    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    /// Run `f` with the connection on a blocking thread.
    pub(crate) async fn call<T, F>(&self, f: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T> + Send + 'static,
    {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            // A panic while the lock was held leaves the connection itself usable.
            let mut guard = conn.lock().unwrap_or_else(|p| p.into_inner());
            f(&mut guard)
        })
        .await
        .map_err(|e| StoreError::Task(e.to_string()))?
    }
}

fn prepare(conn: &Connection, on_disk: bool) -> Result<()> {
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    if on_disk {
        // `journal_mode` answers with the mode it is now in.
        let _mode: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0))?;
        conn.execute_batch("PRAGMA synchronous = NORMAL;")?;
    }
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    migrate(conn)
}

fn migrate(conn: &Connection) -> Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    let have = MIGRATIONS.len() as i64;
    if version > have {
        return Err(StoreError::Open(format!(
            "it was made by a newer version of the app (schema {version}, this one knows {have})"
        )));
    }
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(version as usize) {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(sql)?;
        tx.execute_batch(&format!("PRAGMA user_version = {}", i + 1))?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod testutil;

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn opens_migrates_and_reopens() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).await.unwrap();
        let v: i64 = store
            .call(|c| Ok(c.query_row("PRAGMA user_version", [], |r| r.get(0))?))
            .await
            .unwrap();
        assert_eq!(v, MIGRATIONS.len() as i64);
        let mode: String = store
            .call(|c| Ok(c.query_row("PRAGMA journal_mode", [], |r| r.get(0))?))
            .await
            .unwrap();
        assert_eq!(mode.to_lowercase(), "wal");
        let fk: i64 = store
            .call(|c| Ok(c.query_row("PRAGMA foreign_keys", [], |r| r.get(0))?))
            .await
            .unwrap();
        assert_eq!(fk, 1);
        drop(store);
        // Opening again applies nothing twice.
        let again = Store::open(dir.path()).await.unwrap();
        assert!(again.path().unwrap().ends_with(FILE_NAME));
    }

    #[tokio::test]
    async fn a_first_version_database_keeps_its_rows() {
        let dir = tempfile::tempdir().unwrap();
        {
            let conn = Connection::open(dir.path().join(FILE_NAME)).unwrap();
            conn.execute_batch(MIGRATIONS[0]).unwrap();
            conn.execute_batch(
                "PRAGMA user_version = 1;
                 INSERT INTO projects (id, name, path, created_at, last_opened_at)
                     VALUES ('p', 'p', '/p', 1, 1);
                 INSERT INTO threads (id, project_id, title, status, provider_id, mode, access,
                     workspace_kind, workspace_path, created_at, updated_at)
                     VALUES ('t', 'p', 'T', 'idle', 'fake', 'build', 'auto_edit', 'local', '/p', 1, 1);
                 INSERT INTO checkpoints (id, thread_id, turn_id, label, created_at, tree)
                     VALUES ('c1', 't', NULL, 'Before', 2, 'abc');
                 INSERT INTO queued_turns (turn_id, thread_id, created_at, input_json)
                     VALUES ('q', 't', 3, '[]');",
            )
            .unwrap();
        }
        let store = Store::open(dir.path()).await.unwrap();
        let row = store.checkpoint("t", "c1").await.unwrap().unwrap();
        assert_eq!(row.tree, "abc");
        assert_eq!(row.checkpoint.too_large, None);
        let q = store.queued("t").await.unwrap();
        assert_eq!(q.len(), 1);
        assert!(!q[0].held);
    }
}
