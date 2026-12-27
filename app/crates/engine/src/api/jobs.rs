//! `jobs.*`: the work a project has done by itself at set times.

use std::sync::Arc;

use pp_protocol::api::jobs::{
    site, Job, JobLimitParams, JobLimitResult, JobMergeResult, JobRef, JobRun, JobRunRef,
    JobRunState, JobSaveParams, JobsDismiss, JobsLimit, JobsList, JobsListResult, JobsMerge,
    JobsRef, JobsRemove, JobsRun, JobsSave,
};
use pp_protocol::ApiError;
use pp_rpc::Router;

use super::serve;
use crate::core::Engine;
use crate::util::{new_id, now_ms};

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, JobsList, list);
    serve!(router, engine, JobsLimit, limit);
    serve!(router, engine, JobsSave, save);
    serve!(router, engine, JobsRemove, remove);
    serve!(router, engine, JobsRun, run);
    serve!(router, engine, JobsDismiss, dismiss);
    serve!(router, engine, JobsMerge, merge);
}

async fn list(engine: &Arc<Engine>, p: JobsRef) -> Result<JobsListResult, ApiError> {
    let project = engine.project(&p.project_id).await?;
    let mut runs = engine.store.job_runs(Some(&project.id)).await?;
    runs.reverse();
    Ok(JobsListResult {
        jobs: engine.store.jobs(Some(&project.id)).await?,
        runs,
        problem: (!project.is_git).then(|| crate::jobs::NOT_GIT.to_owned()),
    })
}

fn gone() -> ApiError {
    ApiError::not_found("That job isn't there any more.")
}

/// A job of a project with nothing filled in.
fn blank(project_id: &str) -> Job {
    Job {
        id: new_id(),
        project_id: project_id.to_owned(),
        name: String::new(),
        task: String::new(),
        days: Vec::new(),
        at_minute: 0,
        before_reset: None,
        enabled: false,
        helper: None,
        agent: None,
        reviewer: None,
        web: false,
        sites: Vec::new(),
        packages: false,
        review: true,
        report: false,
        created_at: now_ms(),
        next_at: None,
        reset_at: None,
        since: None,
        held: None,
    }
}

/// The weekly limit a job counts against, asked of its agent now.
async fn limit_now(engine: &Engine, job: &Job) -> Result<JobLimitResult, ApiError> {
    let (helper, _) = crate::jobs::limit_for(engine, job)
        .await
        .map_err(ApiError::invalid)?;
    crate::limits::ask(engine, &helper.provider_id, crate::limits::LOOKED_AT).await;
    let window = crate::limits::long(engine, &helper.provider_id, helper.model.as_deref());
    let resets_at = window
        .as_ref()
        .and_then(|w| crate::jobs::reset_running(w, now_ms()));
    Ok(JobLimitResult {
        agent: engine
            .providers
            .info(&helper.provider_id)
            .map(|p| p.name)
            .unwrap_or(helper.provider_id),
        limit: window.as_ref().map(|w| crate::limits::spoken(&w.label)),
        used_percent: window.and_then(|w| w.used_percent),
        resets_at,
    })
}

async fn limit(engine: &Arc<Engine>, p: JobLimitParams) -> Result<JobLimitResult, ApiError> {
    let project = engine.project(&p.project_id).await?;
    let job = Job {
        helper: p.helper.filter(|h| !h.trim().is_empty()),
        agent: p.agent,
        ..blank(&project.id)
    };
    limit_now(engine, &job).await
}

async fn save(engine: &Arc<Engine>, p: JobSaveParams) -> Result<Job, ApiError> {
    if let Some(fault) = p.fault() {
        return Err(ApiError::invalid(fault));
    }
    let project = engine.project(&p.project_id).await?;
    for agent in [&p.agent, &p.reviewer].into_iter().flatten() {
        if engine.providers.info(&agent.provider_id).is_none() {
            return Err(ApiError::invalid(format!(
                "The agent \"{}\" is not known on this computer.",
                agent.provider_id
            )));
        }
    }
    let mut sites: Vec<String> = p.sites.iter().filter_map(|s| site(s)).collect();
    sites.sort_unstable();
    sites.dedup();
    let mut days = p.days.clone();
    days.sort_unstable();
    days.dedup();
    let old = match &p.job_id {
        Some(id) => engine
            .store
            .job(id)
            .await?
            .filter(|j| j.project_id == project.id)
            .ok_or_else(gone)?,
        None => blank(&project.id),
    };
    let new = p.job_id.is_none();
    let fill = move |job: &mut Job| {
        let same = job.enabled == p.enabled && job.before_reset == p.before_reset;
        if !same || job.since.is_none() {
            job.since = p.before_reset.map(|_| now_ms());
        }
        job.before_reset = p.before_reset;
        job.name = p.name.trim().to_owned();
        job.task = p.task.trim().to_owned();
        job.days = days;
        job.at_minute = p.at_minute;
        job.enabled = p.enabled;
        job.helper = p.helper.filter(|h| !h.trim().is_empty());
        job.agent = p.agent;
        job.reviewer = p.reviewer;
        job.web = p.web;
        job.sites = sites;
        // One that only finds something out changes no packages, and leaves no work to check.
        job.packages = p.packages && !p.report;
        job.review = p.review;
        job.report = p.report;
        job.held = None;
    };
    let mut job = old;
    fill(&mut job);
    if job.enabled && job.before_reset.is_some() {
        let known = limit_now(engine, &job).await?;
        if known.limit.is_none() {
            return Err(ApiError::invalid(format!(
                "{} does not say when its weekly limit resets. Choose days and a time instead.",
                known.agent
            )));
        }
    }
    (job.next_at, job.reset_at) = crate::jobs::next_time(engine, &job, now_ms()).await;
    if new {
        engine.store.insert_job(&job).await?;
    } else {
        let kept = job.clone();
        engine
            .store
            .update_job(&job.id, move |j| {
                *j = kept;
                true
            })
            .await?
            .ok_or_else(gone)?;
    }
    crate::jobs::look_on(engine).await;
    crate::jobs::changed(engine, &project.id);
    Ok(job)
}

async fn found(engine: &Engine, id: &str) -> Result<Job, ApiError> {
    engine.store.job(id).await?.ok_or_else(gone)
}

async fn remove(engine: &Arc<Engine>, p: JobRef) -> Result<JobsListResult, ApiError> {
    let job = found(engine, &p.job_id).await?;
    for run in engine.store.job_runs(Some(&job.project_id)).await? {
        if run.job_id == job.id && at_work(&run) {
            set_aside(engine, &run).await?;
        }
    }
    engine.store.delete_job(&job.id).await?;
    crate::jobs::look_on(engine).await;
    crate::jobs::changed(engine, &job.project_id);
    let project_id = job.project_id;
    list(engine, JobsRef { project_id }).await
}

async fn run(engine: &Arc<Engine>, p: JobRef) -> Result<JobsListResult, ApiError> {
    let job = found(engine, &p.job_id).await?;
    let project = engine.project(&job.project_id).await?;
    if !project.is_git {
        return Err(ApiError::invalid(crate::jobs::NOT_GIT));
    }
    if !crate::jobs::begin(engine, &job.id, false).await {
        return Err(ApiError::conflict("This job is being done already."));
    }
    let project_id = job.project_id;
    list(engine, JobsRef { project_id }).await
}

fn at_work(run: &JobRun) -> bool {
    matches!(run.state, JobRunState::Working | JobRunState::Reviewing)
}

async fn found_run(engine: &Engine, id: &str) -> Result<JobRun, ApiError> {
    engine
        .store
        .job_run(id)
        .await?
        .ok_or_else(|| ApiError::not_found("That work isn't there any more."))
}

async fn set_aside(engine: &Arc<Engine>, run: &JobRun) -> Result<JobRun, ApiError> {
    let kept = engine
        .store
        .update_job_run(&run.id, |r| {
            let may = r.state != JobRunState::Merged;
            if may {
                r.state = match r.state {
                    JobRunState::Reported | JobRunState::Read => JobRunState::Read,
                    _ => JobRunState::Dismissed,
                };
                r.ended_at = r.ended_at.or(Some(now_ms()));
            }
            may
        })
        .await?
        .ok_or_else(|| ApiError::conflict("This work is merged already."))?;
    // One at work gives up its copy itself, when it has stopped.
    let was_at_work = at_work(run);
    crate::jobs::stop(engine, run).await;
    if !was_at_work {
        crate::jobs::let_go(engine, &kept).await;
    }
    crate::jobs::changed(engine, &kept.project_id);
    Ok(kept)
}

async fn dismiss(engine: &Arc<Engine>, p: JobRunRef) -> Result<JobRun, ApiError> {
    let run = found_run(engine, &p.run_id).await?;
    set_aside(engine, &run).await
}

/// Bring a run's work into the project's folder. Only ever on the person's own say.
async fn merge(engine: &Arc<Engine>, p: JobRunRef) -> Result<JobMergeResult, ApiError> {
    let run = found_run(engine, &p.run_id).await?;
    let thread = match (&run.state, &run.run) {
        (JobRunState::Proposed, Some(thread)) => thread,
        _ => {
            return Err(ApiError::conflict(
                "There is no work waiting to be merged for this one.",
            ))
        }
    };
    let project = engine.project(&run.project_id).await?;
    let said = super::issues::bring_in(engine, &project, thread).await?;
    engine
        .store
        .update_job_run(&run.id, |r| {
            r.state = JobRunState::Merged;
            true
        })
        .await?;
    // Its copy is not needed any more: with a job every night they would add up.
    crate::jobs::let_go(engine, &run).await;
    crate::jobs::changed(engine, &run.project_id);
    // What git says of it is for an agent to read.
    let said = if said.starts_with("Merged") {
        let checked = said.contains("passed on the helper's work");
        format!(
            "Merged into your folder.{}",
            if checked {
                " The project's check passed first."
            } else {
                ""
            }
        )
    } else {
        said
    };
    Ok(JobMergeResult { said })
}
