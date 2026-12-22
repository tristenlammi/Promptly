//! Issues: faults reported against a project. Each is kept whole, as JSON.

use pp_protocol::api::issues::Issue;
use rusqlite::{params, OptionalExtension};

use crate::codec::{from_json, json};
use crate::{Result, Store};

impl Store {
    /// A project's issues, the one seen last first.
    pub async fn issues(&self, project_id: &str) -> Result<Vec<Issue>> {
        let id = project_id.to_owned();
        let mut all: Vec<Issue> = self
            .call(move |c| {
                let mut stmt = c.prepare("SELECT json FROM issues WHERE project_id = ?1")?;
                let rows = stmt.query_map([id], |r| r.get::<_, String>(0))?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(from_json(&row?)?);
                }
                Ok(out)
            })
            .await?;
        all.sort_by(|a, b| b.last_seen.cmp(&a.last_seen));
        Ok(all)
    }

    pub async fn issue(&self, id: &str) -> Result<Option<Issue>> {
        let id = id.to_owned();
        self.call(move |c| {
            c.query_row("SELECT json FROM issues WHERE id = ?1", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
            .map(|j| from_json(&j))
            .transpose()
        })
        .await
    }

    /// Keep an issue: a new one, or one that is there, as it is now.
    pub async fn put_issue(&self, issue: &Issue) -> Result<()> {
        let (i, text) = (issue.clone(), json(issue)?);
        self.call(move |c| {
            c.execute(
                "INSERT INTO issues (id, project_id, fingerprint, json) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(id) DO UPDATE SET json = excluded.json",
                params![i.id, i.project_id, i.fingerprint, text],
            )?;
            Ok(())
        })
        .await
    }
}
