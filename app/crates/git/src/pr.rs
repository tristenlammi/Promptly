//! Pull requests, through the `gh` program if it is installed and signed in. No other host.

use std::path::Path;

use pp_protocol::api::git::{GitPullRequest, GitPullRequestParams, GitPullRequestResult};
use pp_protocol::ApiError;

use crate::ops;
use crate::parse::parse_pull_request;
use crate::repo::remotes;
use crate::run::{run_gh, Kind, Output, RunError};

const NOT_INSTALLED: &str = "Pull requests need the GitHub command line program (gh), which isn't installed. Install it from https://cli.github.com, then run `gh auth login` in a terminal.";

const VIEW_FIELDS: &str = "url,number,state,title,isDraft";

/// What `gh` said, as a sentence about why pull requests aren't available. Based on its words,
/// which don't change much between versions; anything unrecognised is passed on as it is.
fn explain(output: &Output) -> String {
    let text = output.message();
    let lower = text.to_lowercase();
    if lower.contains("gh auth login")
        || lower.contains("not logged in")
        || lower.contains("authentication required")
        || lower.contains("http 401")
    {
        return "gh isn't signed in to GitHub. Run `gh auth login` in a terminal, then try again."
            .to_owned();
    }
    if lower.contains("none of the git remotes") || lower.contains("known github host") {
        return "This repository's remote isn't on a GitHub host that gh knows. Pull requests work only with GitHub, through gh.".to_owned();
    }
    if lower.contains("could not resolve to a repository") {
        return "GitHub doesn't know this repository (or gh can't see it). Check the remote and that gh is signed in to the right account.".to_owned();
    }
    if text.is_empty() {
        "gh failed without saying why.".to_owned()
    } else {
        format!("gh said: {text}")
    }
}

fn run_error(e: RunError) -> String {
    match e {
        RunError::Missing => NOT_INSTALLED.to_owned(),
        RunError::TimedOut(secs) => format!("gh took longer than {secs} seconds and was stopped."),
        RunError::Spawn(why) => format!("gh could not be started: {why}"),
    }
}

fn unavailable(why: impl Into<String>) -> GitPullRequestResult {
    GitPullRequestResult {
        pull_request: None,
        unavailable: Some(why.into()),
    }
}

/// The pull request of the current branch.
pub async fn get(dir: &Path) -> Result<GitPullRequestResult, ApiError> {
    match remotes(dir).await {
        Ok(r) if r.is_empty() => {
            return Ok(unavailable(
                "This repository has no remote, so there is nowhere to open a pull request.",
            ))
        }
        Err(e) => return Err(e),
        Ok(_) => {}
    }
    if crate::current_branch(dir).await.is_none() {
        return Ok(unavailable(
            "No branch is checked out right now, so there is no pull request to show.",
        ));
    }
    let out = match run_gh(dir, Kind::Long, ["pr", "view", "--json", VIEW_FIELDS], None).await {
        Ok(out) => out,
        Err(e) => return Ok(unavailable(run_error(e))),
    };
    if out.success() {
        return Ok(match parse_pull_request(&out.out()) {
            Some(pr) => GitPullRequestResult {
                pull_request: Some(pr),
                unavailable: None,
            },
            None => unavailable("gh answered in a form this app doesn't understand."),
        });
    }
    if out
        .message()
        .to_lowercase()
        .contains("no pull requests found")
    {
        return Ok(GitPullRequestResult {
            pull_request: None,
            unavailable: None,
        });
    }
    Ok(unavailable(explain(&out)))
}

/// Push the branch if needed, then open a pull request.
pub async fn create(dir: &Path, p: &GitPullRequestParams) -> Result<GitPullRequest, ApiError> {
    if p.title.trim().is_empty() {
        return Err(ApiError::invalid("Give the pull request a title first."));
    }
    let branch = ops::require_branch(dir).await?;
    // Ask gh first: no point pushing if it can't open the request afterwards.
    let existing = get(dir).await?;
    if let Some(why) = existing.unavailable {
        return Err(ApiError::new("git_pr_unavailable", why));
    }
    if let Some(pr) = existing.pull_request {
        return Err(ApiError::conflict(format!(
            "{branch} already has a pull request: {}",
            pr.url
        )));
    }
    ops::push(dir).await?;

    let mut args: Vec<String> = vec![
        "pr".into(),
        "create".into(),
        format!("--title={}", p.title.trim()),
        "--body-file=-".into(),
    ];
    if let Some(base) = p.base.as_deref().filter(|b| !b.is_empty()) {
        args.push(format!("--base={base}"));
    }
    if p.draft {
        args.push("--draft".into());
    }
    let out = run_gh(dir, Kind::Long, &args, Some(p.body.as_bytes()))
        .await
        .map_err(|e| ApiError::new("git_pr_unavailable", run_error(e)))?;
    if !out.success() {
        return Err(ApiError::new(
            "git_pr_failed",
            format!("The pull request wasn't opened. {}", explain(&out)),
        ));
    }
    let url = out
        .out()
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| l.starts_with("http"))
        .map(str::to_owned);
    if let Ok(view) = get(dir).await {
        if let Some(pr) = view.pull_request {
            return Ok(pr);
        }
    }
    let Some(url) = url else {
        return Err(ApiError::new(
            "git_pr_failed",
            "gh says it opened the pull request but didn't give its address. Look for it on GitHub.",
        ));
    };
    let number = url.rsplit('/').next().and_then(|n| n.parse().ok());
    Ok(GitPullRequest {
        url,
        number,
        state: if p.draft { "draft" } else { "open" }.to_owned(),
        title: p.title.trim().to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(text: &str) -> Output {
        Output {
            code: Some(1),
            stdout: Vec::new(),
            stderr: text.as_bytes().to_vec(),
            truncated: false,
        }
    }

    #[test]
    fn explains_gh_failures() {
        assert!(explain(&said(
            "To get started with GitHub CLI, please run:  gh auth login"
        ))
        .contains("gh auth login"));
        assert!(explain(&said(
            "none of the git remotes configured for this repository point to a known GitHub host"
        ))
        .contains("isn't on a GitHub host"));
        assert!(explain(&said("boom")).contains("boom"));
    }

    #[test]
    fn not_installed_sentence_says_what_to_run() {
        let s = run_error(RunError::Missing);
        assert!(s.contains("cli.github.com") && s.contains("gh auth login"));
    }
}
