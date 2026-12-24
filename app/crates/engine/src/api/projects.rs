//! `projects.*`. A project is a folder the person works in; forgetting one never touches the
//! folder.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use pp_protocol::api::projects::{
    ConversationUsage, Project, ProjectIcon, ProjectRef, ProjectSetup, ProjectsAdd,
    ProjectsAddParams, ProjectsIcon, ProjectsList, ProjectsListResult, ProjectsMain, ProjectsPlans,
    ProjectsPlansParams, ProjectsRemove, ProjectsRemoveResult, ProjectsUpdate,
    ProjectsUpdateParams, ProjectsUsage, ProjectsUsageParams, ProjectsUsageResult, UsedFor,
    WorktreeLeft,
};
use pp_protocol::api::threads::{ThreadDeleted, ThreadRemoved, WorkspaceKind};
use pp_protocol::{ApiError, Empty};
use pp_rpc::Router;

use super::serve;
use crate::core::Engine;
use crate::util::{new_id, now_ms, plain_path};

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, ProjectsList, list);
    serve!(router, engine, ProjectsAdd, add);
    serve!(router, engine, ProjectsUpdate, update);
    serve!(router, engine, ProjectsRemove, remove);
    serve!(router, engine, ProjectsMain, main_thread);
    serve!(router, engine, ProjectsPlans, set_plans);
    serve!(router, engine, ProjectsIcon, icon);
    serve!(router, engine, ProjectsUsage, usage);
}

async fn list(engine: &Arc<Engine>, _: Empty) -> Result<ProjectsListResult, ApiError> {
    Ok(ProjectsListResult {
        projects: engine.projects().await?,
    })
}

async fn icon(engine: &Arc<Engine>, p: ProjectRef) -> Result<ProjectIcon, ApiError> {
    let picture = crate::icons::picture(engine, &p.project_id).await;
    let (version, data) = picture.unzip();
    Ok(ProjectIcon { version, data })
}

/// What each conversation of a project used, by the agents' own figures.
async fn usage(
    engine: &Arc<Engine>,
    p: ProjectsUsageParams,
) -> Result<ProjectsUsageResult, ApiError> {
    let used = engine
        .store
        .usage_by_thread(&p.project_id, p.since.unwrap_or(0))
        .await?;
    let mut conversations = Vec::new();
    for t in engine.store.threads(Some(&p.project_id), true).await? {
        let Some(turns) = used.get(&t.id) else {
            continue;
        };
        let reviews = t.helper.as_ref().and_then(crate::team::reviewed_by);
        let mut c = ConversationUsage {
            used_for: match &t.helper {
                None => UsedFor::Chat,
                Some(h) if h.name == crate::team::REVIEWER => UsedFor::Review,
                Some(_) => UsedFor::Helper,
            },
            thread_id: t.id,
            title: t.title,
            reviews,
            provider_id: t.provider_id,
            model: t.model,
            turns: turns.len() as u32,
            told: 0,
            input_tokens: 0,
            cached_input_tokens: 0,
            output_tokens: 0,
            cost_usd: 0.0,
        };
        for u in turns.iter().flatten() {
            c.told += 1;
            c.input_tokens += u.input_tokens.unwrap_or(0);
            c.cached_input_tokens += u.cached_input_tokens.unwrap_or(0);
            c.output_tokens += u.output_tokens.unwrap_or(0);
            c.cost_usd += u.cost_usd.unwrap_or(0.0);
        }
        conversations.push(c);
    }
    conversations.sort_by(|a, b| {
        (b.cost_usd, b.output_tokens)
            .partial_cmp(&(a.cost_usd, a.output_tokens))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(ProjectsUsageResult { conversations })
}

async fn canonical(path: &Path) -> Option<PathBuf> {
    tokio::fs::canonicalize(path).await.ok()
}

async fn add(engine: &Arc<Engine>, params: ProjectsAddParams) -> Result<Project, ApiError> {
    let given = PathBuf::from(params.path.trim());
    if !given.is_absolute() {
        return Err(ApiError::invalid(
            "Choose the folder by its full path, starting from the drive or the top folder.",
        ));
    }
    let real = canonical(&given)
        .await
        .ok_or_else(|| ApiError::invalid(format!("There is no folder at {}.", given.display())))?;
    let meta = tokio::fs::metadata(&real)
        .await
        .map_err(|_| ApiError::invalid(format!("There is no folder at {}.", given.display())))?;
    if !meta.is_dir() {
        return Err(ApiError::invalid(format!(
            "{} is a file, not a folder.",
            given.display()
        )));
    }

    // The same folder however it was spelled (case, links, a trailing slash).
    if let Some(found) = find_by_folder(engine, &real).await? {
        return opened(engine, &found.id).await;
    }

    let path = plain_path(&real);
    let name = params
        .name
        .map(|n| n.trim().to_owned())
        .filter(|n| !n.is_empty())
        .or_else(|| path.file_name().map(|n| n.to_string_lossy().into_owned()))
        .unwrap_or_else(|| path.display().to_string());
    let now = now_ms();
    let guess = crate::kinds::guess(&path).await;
    let project = Project {
        id: new_id(),
        name,
        path: path.display().to_string(),
        exists: true,
        is_git: false,
        created_at: now,
        last_opened_at: now,
        default_provider: None,
        default_model: None,
        scripts: Vec::new(),
        setup_command: None,
        permission_rules: Default::default(),
        team: Vec::new(),
        hooks: Vec::new(),
        setup: ProjectSetup {
            check_command: guess_check(&path).await,
            app_kind: guess.kind,
            run_command: guess.run,
            ..Default::default()
        },
        icon: None,
    };
    if let Err(e) = engine.store.insert_project(&project).await {
        // Added at the same moment by another request.
        if let Some(found) = engine.store.project_by_path(&project.path).await? {
            return opened(engine, &found.id).await;
        }
        return Err(e.into());
    }
    crate::icons::look(engine, &project.id, &project.path, true).await;
    engine.emit_projects().await;
    Ok(engine.fill_project(project).await)
}

/// The command that runs a project's tests, when its files say so plainly. It fills in the
/// setup the person is shown next; nothing goes by it before they have saved that.
async fn guess_check(folder: &Path) -> Option<String> {
    let has = |name: &str| folder.join(name).is_file();
    if let Ok(text) = tokio::fs::read_to_string(folder.join("package.json")).await {
        let package: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
        let test = package["scripts"]["test"].as_str().unwrap_or("").trim();
        // What `npm init` writes, and one that never ends.
        if !test.is_empty() && !test.contains("no test specified") && !test.contains("--watch") {
            let run = if has("pnpm-lock.yaml") {
                "pnpm test"
            } else if has("yarn.lock") {
                "yarn test"
            } else if has("bun.lock") || has("bun.lockb") {
                "bun run test"
            } else {
                "npm test"
            };
            return Some(run.into());
        }
    }
    if has("Cargo.toml") {
        return Some("cargo test".into());
    }
    if has("go.mod") {
        return Some("go test ./...".into());
    }
    let pytest = has("pytest.ini")
        || tokio::fs::read_to_string(folder.join("pyproject.toml"))
            .await
            .is_ok_and(|t| t.contains("[tool.pytest"));
    pytest.then(|| "pytest".into())
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn the_test_command_is_read_from_the_projects_files() {
        let tmp = tempfile::tempdir().unwrap();
        let put = |name: &str, text: &str| std::fs::write(tmp.path().join(name), text).unwrap();
        let guess = || super::guess_check(tmp.path());
        assert_eq!(guess().await, None);
        put("pyproject.toml", "[tool.pytest.ini_options]");
        assert_eq!(guess().await.as_deref(), Some("pytest"));
        put("Cargo.toml", "");
        assert_eq!(guess().await.as_deref(), Some("cargo test"));
        put(
            "package.json",
            r#"{"scripts": {"test": "echo \"Error: no test specified\" && exit 1"}}"#,
        );
        assert_eq!(guess().await.as_deref(), Some("cargo test"));
        put("package.json", r#"{"scripts": {"test": "node --test"}}"#);
        assert_eq!(guess().await.as_deref(), Some("npm test"));
        put("pnpm-lock.yaml", "");
        assert_eq!(guess().await.as_deref(), Some("pnpm test"));
    }
}

async fn find_by_folder(engine: &Engine, real: &Path) -> Result<Option<Project>, ApiError> {
    for p in engine.store.projects().await? {
        if canonical(Path::new(&p.path)).await.as_deref() == Some(real) {
            return Ok(Some(p));
        }
    }
    Ok(None)
}

/// Mark a project as just opened, tell the UI, answer it.
async fn opened(engine: &Engine, id: &str) -> Result<Project, ApiError> {
    let now = now_ms();
    let p = engine
        .store
        .update_project(id, move |p| p.last_opened_at = now)
        .await?
        .ok_or_else(|| ApiError::not_found("That project doesn't exist any more."))?;
    engine.emit_projects().await;
    Ok(engine.fill_project(p).await)
}

async fn update(engine: &Arc<Engine>, params: ProjectsUpdateParams) -> Result<Project, ApiError> {
    let name = match params.name {
        Some(n) if n.trim().is_empty() => {
            return Err(ApiError::invalid("A project needs a name."));
        }
        n => n.map(|n| n.trim().to_owned()),
    };
    let rules = params.permission_rules.clone();
    if let Some(r) = &rules {
        crate::util::check_rules(r)?;
    }
    let hooks = params.hooks.clone();
    if let Some(fault) = hooks.as_deref().and_then(pp_protocol::hooks_fault) {
        return Err(ApiError::invalid(fault));
    }
    let team = params.team.clone();
    if let Some(t) = &team {
        crate::util::check_team(engine, t)?;
    }
    let team_was = match &team {
        Some(_) => engine
            .store
            .project(&params.project_id)
            .await?
            .map(|p| p.team),
        None => None,
    };
    let setup = params.setup.clone();
    if let Some(s) = &setup {
        if let Some(fault) = s.usage.fault() {
            return Err(ApiError::invalid(fault));
        }
        if let Some(fault) = crate::issues::setup_fault(&s.issues) {
            return Err(ApiError::invalid(fault));
        }
        if let Some(memory) = &s.memory {
            if engine.providers.get(&memory.provider_id).is_none() {
                return Err(ApiError::invalid(format!(
                    "There is no agent called \"{}\" in this app.",
                    memory.provider_id
                )));
            }
        }
    }
    if let Some(Some(provider)) = &params.default_provider {
        if engine.providers.get(provider).is_none() {
            return Err(ApiError::invalid(format!(
                "There is no agent called \"{provider}\" in this app."
            )));
        }
    }
    let p = engine
        .store
        .update_project(&params.project_id, move |p| {
            if let Some(n) = name {
                p.name = n;
            }
            if let Some(v) = params.default_provider {
                p.default_provider = v;
            }
            if let Some(v) = params.default_model {
                p.default_model = v;
            }
            if let Some(v) = params.setup_command {
                p.setup_command = v.filter(|c| !c.trim().is_empty());
            }
            if let Some(v) = params.scripts {
                p.scripts = v;
            }
            if let Some(v) = rules {
                p.permission_rules = v;
            }
            if let Some(v) = team {
                p.team = v;
            }
            if let Some(v) = hooks {
                p.hooks = v;
            }
            if let Some(mut v) = setup {
                // The Main thread is the engine's to keep.
                v.main_thread = p.setup.main_thread.clone();
                v.issues.last_digest_at = p.setup.issues.last_digest_at;
                v.issues.label = v.issues.label.trim().to_owned();
                v.issues.logs.retain(|l| !l.trim().is_empty());
                v.check_command = v.check_command.filter(|c| !c.trim().is_empty());
                v.run_command = v
                    .run_command
                    .map(|c| c.trim().to_owned())
                    .filter(|c| !c.is_empty());
                p.setup = v;
            }
        })
        .await?
        .ok_or_else(|| ApiError::not_found("That project doesn't exist any more."))?;
    engine.emit_projects().await;
    crate::plan_limit::setting_changed(engine, &p.id).await;
    if team_was.is_some_and(|was| was != p.team) {
        crate::team::team_changed(engine, Some(&p.id)).await;
    }
    Ok(engine.fill_project(p).await)
}

/// Forget the project and its threads. Worktree threads' folders are removed only when
/// asked (`remove_worktrees`), each without force, so one holding uncommitted work stays;
/// every one that stays is listed. The project's own folder is never touched.
async fn remove(
    engine: &Arc<Engine>,
    params: ProjectRef,
) -> Result<ProjectsRemoveResult, ApiError> {
    let project = engine.project(&params.project_id).await?;
    let threads = engine.store.threads(Some(&params.project_id), true).await?;
    for t in &threads {
        engine.stop_actor(&t.id).await;
    }
    let remove_worktrees = params.remove_worktrees.unwrap_or(false);
    let mut left = Vec::new();
    for t in &threads {
        if t.workspace.kind != WorkspaceKind::Worktree {
            continue;
        }
        let path = Path::new(&t.workspace.path);
        if !crate::core::is_dir(path).await {
            continue;
        }
        let mut reason = None;
        if remove_worktrees {
            match pp_git::worktree_remove(
                Path::new(&project.path),
                path,
                t.workspace.branch.as_deref(),
                false,
            )
            .await
            {
                Ok(()) => {
                    if let Err(e) = engine.checkpoints.forget(path).await {
                        tracing::debug!("saved points of {} not forgotten: {e}", path.display());
                    }
                    continue;
                }
                Err(e) => reason = Some(e.message),
            }
        }
        left.push(WorktreeLeft {
            thread_id: t.id.clone(),
            title: t.title.clone(),
            path: t.workspace.path.clone(),
            branch: t.workspace.branch.clone(),
            reason,
        });
    }
    if !engine.store.delete_project(&params.project_id).await? {
        return Err(ApiError::not_found("That project doesn't exist any more."));
    }
    crate::runs::remove_data(engine, &params.project_id);
    for t in threads {
        engine.runs.clear(engine, &t);
        crate::attachments::remove(engine, &t.id).await;
        engine
            .events
            .emit::<ThreadRemoved>(&ThreadDeleted { thread_id: t.id });
    }
    engine.emit_projects().await;
    Ok(ProjectsRemoveResult {
        worktrees_left: (!left.is_empty()).then_some(left),
    })
}

/// Whether the orchestrator's plans start by themselves, on its own: the rest of the setup
/// is left as it is, whoever else is changing it. A plan that waits already goes on waiting.
async fn set_plans(engine: &Arc<Engine>, params: ProjectsPlansParams) -> Result<Project, ApiError> {
    let p = engine
        .store
        .update_project(&params.project_id, move |p| p.setup.plans = params.plans)
        .await?
        .ok_or_else(|| ApiError::not_found("That project doesn't exist any more."))?;
    engine.emit_projects().await;
    Ok(engine.fill_project(p).await)
}

/// The project's Main thread: the one the person talks to the orchestrator in. It works in
/// the project's own folder, on whatever branch is checked out there.
pub(super) async fn main_thread(
    engine: &Arc<Engine>,
    params: ProjectRef,
) -> Result<pp_protocol::api::threads::Thread, ApiError> {
    // Two askers at the same moment get the same thread, not one each.
    let _held = engine.main_lock.lock().await;
    let project = engine.project(&params.project_id).await?;
    // The project is being opened: read its map now, so the first agent to ask does not
    // wait for it.
    {
        let (engine, folder) = (engine.clone(), PathBuf::from(&project.path));
        tokio::spawn(async move {
            engine.map.outline_of(&folder).await;
        });
    }
    if let Some(id) = &project.setup.main_thread {
        if let Some(thread) = engine.store.thread(id).await? {
            if !thread.archived {
                return Ok(thread);
            }
        }
    }
    let thread = super::threads::create_main(engine, &project).await?;
    let id = thread.id.clone();
    engine
        .store
        .update_project(&project.id, move |p| p.setup.main_thread = Some(id))
        .await?;
    engine.emit_projects().await;
    Ok(thread)
}
