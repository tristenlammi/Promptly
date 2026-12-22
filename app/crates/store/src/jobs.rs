//! Repeat jobs and their runs. Each is kept whole, as JSON.
//!
//! Changes are made with a closure on what is there now, so that the person stopping a run
//! and the app moving it along never write over one another.

use pp_protocol::api::jobs::{Job, JobRun};
use rusqlite::{params, Connection, OptionalExtension};
use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::codec::{from_json, json};
use crate::{Result, Store};

fn one<T: DeserializeOwned>(c: &Connection, table: &str, id: &str) -> Result<Option<T>> {
    c.query_row(
        &format!("SELECT json FROM {table} WHERE id = ?1"),
        [id],
        |r| r.get::<_, String>(0),
    )
    .optional()?
    .map(|j| from_json(&j))
    .transpose()
}

fn all<T: DeserializeOwned>(c: &Connection, table: &str, project: Option<&str>) -> Result<Vec<T>> {
    // Ids sort by when they were made.
    let mut stmt = c.prepare(&format!(
        "SELECT json FROM {table} WHERE ?1 IS NULL OR project_id = ?1 ORDER BY id"
    ))?;
    let rows = stmt.query_map([project], |r| r.get::<_, String>(0))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(from_json(&row?)?);
    }
    Ok(out)
}

fn change<T: DeserializeOwned + Serialize>(
    c: &Connection,
    table: &str,
    id: &str,
    f: impl FnOnce(&mut T) -> bool,
) -> Result<Option<T>> {
    let Some(mut value) = one::<T>(c, table, id)? else {
        return Ok(None);
    };
    if !f(&mut value) {
        return Ok(None);
    }
    c.execute(
        &format!("UPDATE {table} SET json = ?2 WHERE id = ?1"),
        params![id, json(&value)?],
    )?;
    Ok(Some(value))
}

impl Store {
    /// A project's jobs, or everyone's; the oldest first.
    pub async fn jobs(&self, project_id: Option<&str>) -> Result<Vec<Job>> {
        let id = project_id.map(str::to_owned);
        self.call(move |c| all(c, "jobs", id.as_deref())).await
    }

    pub async fn job(&self, id: &str) -> Result<Option<Job>> {
        let id = id.to_owned();
        self.call(move |c| one(c, "jobs", &id)).await
    }

    pub async fn insert_job(&self, job: &Job) -> Result<()> {
        let (id, project, text) = (job.id.clone(), job.project_id.clone(), json(job)?);
        self.call(move |c| {
            c.execute(
                "INSERT INTO jobs (id, project_id, json) VALUES (?1, ?2, ?3)",
                params![id, project, text],
            )?;
            Ok(())
        })
        .await
    }

    /// Change a job as it is now. `None` when it is gone, or `f` said to leave it.
    pub async fn update_job(
        &self,
        id: &str,
        f: impl FnOnce(&mut Job) -> bool + Send + 'static,
    ) -> Result<Option<Job>> {
        let id = id.to_owned();
        self.call(move |c| change(c, "jobs", &id, f)).await
    }

    pub async fn delete_job(&self, id: &str) -> Result<bool> {
        let id = id.to_owned();
        self.call(move |c| Ok(c.execute("DELETE FROM jobs WHERE id = ?1", [id])? > 0))
            .await
    }

    /// The runs of a project's jobs, or everyone's; the oldest first.
    pub async fn job_runs(&self, project_id: Option<&str>) -> Result<Vec<JobRun>> {
        let id = project_id.map(str::to_owned);
        self.call(move |c| all(c, "job_runs", id.as_deref())).await
    }

    pub async fn job_run(&self, id: &str) -> Result<Option<JobRun>> {
        let id = id.to_owned();
        self.call(move |c| one(c, "job_runs", &id)).await
    }

    pub async fn insert_job_run(&self, run: &JobRun) -> Result<()> {
        let (id, project, text) = (run.id.clone(), run.project_id.clone(), json(run)?);
        self.call(move |c| {
            c.execute(
                "INSERT INTO job_runs (id, project_id, json) VALUES (?1, ?2, ?3)",
                params![id, project, text],
            )?;
            Ok(())
        })
        .await
    }

    /// Change a run as it is now. `None` when it is gone, or `f` said to leave it.
    pub async fn update_job_run(
        &self,
        id: &str,
        f: impl FnOnce(&mut JobRun) -> bool + Send + 'static,
    ) -> Result<Option<JobRun>> {
        let id = id.to_owned();
        self.call(move |c| change(c, "job_runs", &id, f)).await
    }

    pub async fn delete_job_run(&self, id: &str) -> Result<()> {
        let id = id.to_owned();
        self.call(move |c| {
            c.execute("DELETE FROM job_runs WHERE id = ?1", [id])?;
            Ok(())
        })
        .await
    }
}
