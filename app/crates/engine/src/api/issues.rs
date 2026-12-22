//! `issues.*`: the project's inbox of reported faults, and the fixes proposed for them.

use std::path::Path;
use std::sync::Arc;

use pp_protocol::api::issues::{
    Issue, IssueFixParams, IssueMergeResult, IssueRef, IssueSource, IssueState, IssuesDismiss,
    IssuesFix, IssuesList, IssuesListResult, IssuesMerge, IssuesRef, IssuesRefresh, IssuesReporter,
    IssuesReporterResult,
};
use pp_protocol::{ApiError, Empty};
use pp_rpc::Router;
use serde_json::json;

use super::serve;
use crate::core::Engine;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, IssuesList, list);
    serve!(router, engine, IssuesRefresh, refresh);
    serve!(router, engine, IssuesFix, fix);
    serve!(router, engine, IssuesDismiss, dismiss);
    serve!(router, engine, IssuesMerge, merge);
    serve!(router, engine, IssuesReporter, reporter);
}

async fn list(engine: &Arc<Engine>, p: IssuesRef) -> Result<IssuesListResult, ApiError> {
    let project = engine.project(&p.project_id).await?;
    let issues = engine.store.issues(&project.id).await?;
    let (github_problem, fix_problem, checked_at, started_today) =
        crate::issues::standing(engine, &project).await;
    Ok(IssuesListResult {
        issues,
        github_problem,
        fix_problem,
        checked_at,
        started_today,
    })
}

async fn refresh(engine: &Arc<Engine>, p: IssuesRef) -> Result<IssuesListResult, ApiError> {
    let project = engine.project(&p.project_id).await?;
    if !project.setup.issues.enabled {
        return Err(ApiError::invalid(
            "Issues are switched off for this project.",
        ));
    }
    crate::issues::tick(engine, &project.id, true).await;
    list(engine, p).await
}

async fn found(engine: &Arc<Engine>, id: &str) -> Result<Issue, ApiError> {
    engine
        .store
        .issue(id)
        .await?
        .ok_or_else(|| ApiError::not_found("That issue isn't there any more."))
}

async fn fix(engine: &Arc<Engine>, p: IssueFixParams) -> Result<Issue, ApiError> {
    let mut issue = found(engine, &p.issue_id).await?;
    let anyway = p.anyway.unwrap_or(false);
    match issue.state {
        IssueState::New | IssueState::Failed | IssueState::Dismissed => {}
        IssueState::Suspect if anyway => {}
        IssueState::Suspect => {
            return Err(ApiError::conflict(
                "The checker set this report aside. Read it yourself first; then you can have it fixed anyway.",
            ))
        }
        IssueState::Checking | IssueState::Fixing => {
            return Err(ApiError::conflict("This one is being worked on already."))
        }
        IssueState::Proposed | IssueState::Merged => {
            return Err(ApiError::conflict("This one has a fix already."))
        }
    }
    let project = engine.project(&issue.project_id).await?;
    if !project.setup.issues.enabled {
        return Err(ApiError::invalid(
            "Issues are switched off for this project.",
        ));
    }
    issue.state = if anyway {
        IssueState::Suspect
    } else {
        IssueState::New
    };
    issue.wanted = true;
    issue.unchecked = anyway;
    issue.run = None;
    issue.turn = None;
    engine.store.put_issue(&issue).await?;
    crate::issues::tick(engine, &project.id, false).await;
    found(engine, &p.issue_id).await
}

async fn dismiss(engine: &Arc<Engine>, p: IssueRef) -> Result<Issue, ApiError> {
    let mut issue = found(engine, &p.issue_id).await?;
    if issue.state == IssueState::Merged {
        return Err(ApiError::conflict("Its fix is merged already."));
    }
    crate::issues::stop(engine, &issue).await;
    issue.state = IssueState::Dismissed;
    issue.wanted = false;
    engine.store.put_issue(&issue).await?;
    engine
        .events
        .emit::<pp_protocol::api::issues::IssuesChanged>(
            &pp_protocol::api::issues::IssuesChangedEvent {
                project_id: issue.project_id.clone(),
            },
        );
    Ok(issue)
}

/// Merge what the helper's run `run` did in a copy of its own into the project's folder.
/// Answers what came of it; a merge that does not go through leaves the folder as it was.
pub(super) async fn bring_in(
    engine: &Arc<Engine>,
    project: &pp_protocol::api::projects::Project,
    run: &str,
) -> Result<String, ApiError> {
    let Some(main) = &project.setup.main_thread else {
        return Err(ApiError::invalid("The project's Main chat is gone."));
    };
    // Work that changed nothing has had its copy tidied away already: there is nothing
    // to bring in, and that is no fault.
    let folder = engine.thread(main).await?.workspace.path;
    let in_place = engine
        .store
        .thread(run)
        .await?
        .is_none_or(|t| t.workspace.path == folder);
    let said = if in_place {
        "It changed nothing that is not in the project already.".to_owned()
    } else {
        crate::team::merge_run(engine, main, &json!({"run": run}))
            .await
            .map_err(ApiError::invalid)?
    };
    if said.starts_with("[conflicts]") {
        // Nothing is left half done in the person's folder.
        let _ = crate::team::merge_run(engine, main, &json!({"run": run, "abort": true})).await;
        return Err(ApiError::conflict(
            "This work no longer fits the project as it is now: it changes the same lines as newer work. Nothing was merged. Have it done again, or open its chat and ask the helper to bring its branch up to date.",
        ));
    }
    Ok(said)
}

/// Bring a proposed fix into the project's folder: the same merge the coordinator has, with
/// the project's check run first. Only ever on the person's own say.
async fn merge(engine: &Arc<Engine>, p: IssueRef) -> Result<IssueMergeResult, ApiError> {
    let mut issue = found(engine, &p.issue_id).await?;
    if issue.state != IssueState::Proposed {
        return Err(ApiError::conflict(
            "There is no fix waiting to be merged for this one.",
        ));
    }
    let project = engine.project(&issue.project_id).await?;
    let Some(run) = &issue.run else {
        return Err(ApiError::invalid("The fix's chat is gone."));
    };
    let said = bring_in(engine, &project, run).await?;
    issue.state = IssueState::Merged;
    engine.store.put_issue(&issue).await?;
    let mut said = said;
    if let (IssueSource::Github, Some(number), true) = (
        issue.source,
        issue.number,
        project.setup.issues.close_on_merge,
    ) {
        let closed = pp_git::gh(
            Path::new(&project.path),
            [
                "issue".to_owned(),
                "close".to_owned(),
                number.to_string(),
                "--comment".to_owned(),
                "A fix for this was merged with Promptly Projects. It is in the next release."
                    .to_owned(),
            ],
        )
        .await;
        said.push_str(match closed {
            pp_git::Gh::Said(_) => "\nThe issue was closed on GitHub.",
            _ => "\nThe issue could not be closed on GitHub: close it there yourself.",
        });
    }
    engine
        .events
        .emit::<pp_protocol::api::issues::IssuesChanged>(
            &pp_protocol::api::issues::IssuesChangedEvent {
                project_id: issue.project_id.clone(),
            },
        );
    Ok(IssueMergeResult { said })
}

async fn reporter(_: &Arc<Engine>, _: Empty) -> Result<IssuesReporterResult, ApiError> {
    Ok(IssuesReporterResult {
        markdown: crate::issues::REPORTER.to_owned(),
    })
}
