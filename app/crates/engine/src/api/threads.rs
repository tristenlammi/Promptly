//! `threads.*`.

use pp_protocol::api::browser::BROWSER_PROJECT;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use pp_protocol::api::projects::Project;
use pp_protocol::api::settings::Settings;
use pp_protocol::api::threads::{
    NewWorkspace, Thread, ThreadDeleted, ThreadField, ThreadRef, ThreadRemoved, ThreadStatus,
    ThreadUpdated, ThreadWorkspace, ThreadsCommands, ThreadsCommandsResult, ThreadsCreate,
    ThreadsCreateParams, ThreadsDelete, ThreadsDeleteParams, ThreadsFork, ThreadsForkParams,
    ThreadsGet, ThreadsGetResult, ThreadsList, ThreadsListParams, ThreadsListResult, ThreadsRewind,
    ThreadsRewindParams, ThreadsSide, ThreadsUpdate, ThreadsUpdateParams, WorkspaceKind,
};
use pp_protocol::Access;
use pp_protocol::{codes, ApiError, Empty};
use pp_rpc::Router;

use super::serve;
use crate::actor::Cmd;
use crate::core::{ask, queued_message, Engine};
use crate::util::{new_id, now_ms, plain_path, DEFAULT_TITLE};

/// How long a thread made with no agent named anywhere waits for the registry's first look
/// at the providers (each provider has 15 s there).
const PROBE_LIMIT: Duration = Duration::from_secs(20);

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, ThreadsList, list);
    serve!(router, engine, ThreadsCreate, create);
    serve!(router, engine, ThreadsGet, get);
    serve!(router, engine, ThreadsUpdate, update);
    serve!(router, engine, ThreadsDelete, delete);
    serve!(router, engine, ThreadsCommands, commands);
    serve!(router, engine, ThreadsSide, side);
    serve!(router, engine, ThreadsFork, fork);
    serve!(router, engine, ThreadsRewind, rewind);
}

async fn list(engine: &Arc<Engine>, p: ThreadsListParams) -> Result<ThreadsListResult, ApiError> {
    Ok(ThreadsListResult {
        threads: engine
            .store
            .threads(p.project_id.as_deref(), p.include_archived)
            .await?,
    })
}

/// The provider for a new thread: asked for, else the project's, else the settings', else
/// the first one installed.
async fn pick_provider(
    engine: &Engine,
    asked: Option<String>,
    project: &Project,
    settings: &Settings,
) -> Result<String, ApiError> {
    if let Some(id) = asked {
        // It has no hands for this computer's files.
        if id == pp_provider::OTHER_COMPUTER && project.id != BROWSER_PROJECT {
            return Err(ApiError::invalid(
                "An agent on another computer can only answer in the browser's chat.",
            ));
        }
        if engine.providers.get(&id).is_none() {
            return Err(ApiError::invalid(format!(
                "There is no agent called \"{id}\" in this app."
            )));
        }
        return Ok(id);
    }
    for id in [&project.default_provider, &settings.default_provider]
        .into_iter()
        .flatten()
    {
        if engine.providers.get(id).is_some() {
            return Ok(id.clone());
        }
    }
    // The registry's last look (best first); the first look if it has not finished yet.
    let mut known = engine.providers.cached();
    if known.is_empty() {
        known = tokio::time::timeout(PROBE_LIMIT, engine.providers.probe_all())
            .await
            .unwrap_or_default();
    }
    known.retain(|p| p.id != pp_provider::OTHER_COMPUTER);
    if let Some(info) = known
        .iter()
        .find(|p| p.installed && p.problem.is_none() && engine.providers.get(&p.id).is_some())
        .or_else(|| known.iter().find(|p| p.installed))
    {
        return Ok(info.id.clone());
    }
    Err(ApiError::new(
        codes::PROVIDER_UNAVAILABLE,
        "No coding agent is installed on this computer. Install one (Claude Code, Codex, \
         Antigravity CLI, ...) and sign in to it, then try again.",
    ))
}

pub(super) async fn create(
    engine: &Arc<Engine>,
    p: ThreadsCreateParams,
) -> Result<Thread, ApiError> {
    let project = engine.project(&p.project_id).await?;
    if !project.exists {
        return Err(ApiError::not_found(format!(
            "The project's folder {} isn't there any more.",
            project.path
        )));
    }
    let settings = engine.store.settings().await?;
    let provider_id = pick_provider(engine, p.provider_id, &project, &settings).await?;
    // A default model belongs to the default provider it was chosen with.
    let model = p.model.or_else(|| {
        if project.default_provider.as_deref() == Some(provider_id.as_str()) {
            project.default_model.clone()
        } else if settings.default_provider.as_deref() == Some(provider_id.as_str()) {
            settings.default_model.clone()
        } else {
            None
        }
    });
    let title = p
        .title
        .map(|t| t.trim().to_owned())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| DEFAULT_TITLE.to_owned());
    let id = new_id();
    let repo = PathBuf::from(&project.path);
    let wanted = p
        .workspace
        .unwrap_or(if settings.worktree_by_default && project.is_git {
            NewWorkspace::Worktree {
                base_branch: None,
                branch: None,
            }
        } else {
            NewWorkspace::Local
        });
    let workspace = match wanted {
        NewWorkspace::Local => ThreadWorkspace {
            kind: WorkspaceKind::Local,
            path: project.path.clone(),
            branch: pp_git::current_branch(&repo).await,
            base_branch: None,
        },
        NewWorkspace::Worktree {
            base_branch,
            branch,
        } => {
            if !project.is_git {
                return Err(ApiError::invalid(
                    "This project's folder isn't a git repository, so a thread can't have a \
                     worktree of its own there. Work in the project's folder instead, or make \
                     the folder a repository first.",
                ));
            }
            let path = engine
                .data_dir
                .join("worktrees")
                .join(&project.id)
                .join(&id);
            let branch = match branch.map(|b| b.trim().to_owned()) {
                Some(b) if !b.is_empty() => b,
                _ => pp_git::free_branch_name(&repo, &title).await,
            };
            let base_name = match &base_branch {
                Some(b) => Some(b.clone()),
                None => pp_git::current_branch(&repo).await,
            };
            pp_git::worktree_add(&repo, &path, &branch, base_branch.as_deref()).await?;
            ThreadWorkspace {
                kind: WorkspaceKind::Worktree,
                path: plain_path(&path).display().to_string(),
                branch: Some(branch),
                base_branch: base_name,
            }
        }
    };
    let now = now_ms();
    let thread = Thread {
        id,
        project_id: project.id.clone(),
        title,
        status: ThreadStatus::Idle,
        provider_id,
        model,
        effort: p.effort.or(settings.default_effort),
        mode: p.mode.unwrap_or(settings.default_mode),
        access: p.access.unwrap_or(settings.default_access),
        workspace,
        created_at: now,
        updated_at: now,
        archived: false,
        unread: false,
        usage: None,
        preview: None,
        side_of: None,
        waits_for: None,
        goal: None,
        helper: None,
    };
    if let Err(e) = engine.store.insert_thread(&thread).await {
        // A worktree made for a thread that could not be kept is nobody's: take it back.
        if thread.workspace.kind == WorkspaceKind::Worktree {
            let _ = pp_git::worktree_remove(
                &repo,
                Path::new(&thread.workspace.path),
                thread.workspace.branch.as_deref(),
                true,
            )
            .await;
        }
        return Err(e.into());
    }
    engine
        .store
        .update_project(&project.id, move |p| p.last_opened_at = now)
        .await?;
    engine.events.emit::<ThreadUpdated>(&thread);
    engine.emit_projects().await;
    // A new worktree gets the project's setup command before its first turn.
    let setup = project
        .setup_command
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty());
    if let (WorkspaceKind::Worktree, Some(command)) = (thread.workspace.kind, setup) {
        let tx = engine.actor(&thread.id)?;
        let command = command.to_owned();
        if tx.send(Cmd::Setup { command }).await.is_err() {
            tracing::warn!("thread {}: the setup command was not started", thread.id);
        }
    }
    Ok(thread)
}

async fn get(engine: &Arc<Engine>, p: ThreadRef) -> Result<ThreadsGetResult, ApiError> {
    let thread = engine.thread(&p.thread_id).await?;
    let turns = engine.store.turns(&p.thread_id).await?;
    let mut items = engine.store.items(&p.thread_id).await?;
    // Text that is still streaming is ahead in memory of what the database has.
    if let Some(tx) = engine.existing_actor(&p.thread_id) {
        if let Ok(live) = ask(&tx, |reply| Cmd::Snapshot { reply }).await {
            for fresh in live {
                if let Some(slot) = items.iter_mut().find(|i| i.id == fresh.id) {
                    *slot = fresh;
                }
            }
        }
    }
    let queued = engine
        .store
        .queued(&p.thread_id)
        .await?
        .into_iter()
        .map(queued_message)
        .collect();
    Ok(ThreadsGetResult {
        thread,
        turns,
        items,
        queued: Some(queued),
    })
}

async fn update(engine: &Arc<Engine>, p: ThreadsUpdateParams) -> Result<Thread, ApiError> {
    let title = match p.title {
        Some(t) if t.trim().is_empty() => return Err(ApiError::invalid("A thread needs a title.")),
        t => t.map(|t| t.trim().to_owned()),
    };
    let access_changed = p.access.is_some();
    let updated = engine
        .adjust_thread(&p.thread_id, move |t| {
            if let Some(v) = title {
                t.title = v;
            }
            if let Some(v) = p.model {
                t.model = Some(v);
            }
            if let Some(v) = p.effort {
                t.effort = Some(v);
            }
            if let Some(v) = p.mode {
                t.mode = v;
            }
            if let Some(v) = p.access {
                t.access = v;
            }
            if let Some(v) = p.archived {
                t.archived = v;
            }
            if let Some(v) = p.unread {
                t.unread = v;
            }
            for field in p.clear.unwrap_or_default() {
                match field {
                    ThreadField::Model => t.model = None,
                    ThreadField::Effort => t.effort = None,
                }
            }
        })
        .await?
        .ok_or_else(|| ApiError::not_found("That thread doesn't exist any more."))?;
    // What the thread may do holds for its helpers too: those at work hear of it now.
    if access_changed {
        let mut ids = vec![updated.id.clone()];
        if let Ok(helpers) = engine.store.helper_threads(&updated.id).await {
            ids.extend(helpers.into_iter().map(|t| t.id));
        }
        for id in ids {
            if let Some(tx) = engine.existing_actor(&id) {
                let _ = tx.send(Cmd::AccessChanged).await;
            }
        }
    }
    Ok(updated)
}

/// How long what an agent said about its commands and skills is believed. Short, so a skill
/// the person just wrote turns up; long enough that typing `/` twice asks once.
const COMMANDS_FRESH: Duration = Duration::from_secs(20);
/// How long an agent has to say which commands it has.
const COMMANDS_LIMIT: Duration = Duration::from_secs(10);

async fn commands(engine: &Arc<Engine>, p: ThreadRef) -> Result<ThreadsCommandsResult, ApiError> {
    let thread = engine.thread(&p.thread_id).await?;
    let key = (thread.provider_id.clone(), thread.workspace.path.clone());
    let cached = |fresh_only: bool| {
        let map = engine.commands.lock().unwrap_or_else(|p| p.into_inner());
        map.get(&key)
            .filter(|(at, _)| !fresh_only || at.elapsed() < COMMANDS_FRESH)
            .map(|(_, c)| c.clone())
    };
    if let Some(commands) = cached(true) {
        return Ok(ThreadsCommandsResult { commands });
    }
    let asked = match engine.providers.get(&thread.provider_id) {
        Some(provider) => {
            let cwd = PathBuf::from(&thread.workspace.path);
            tokio::time::timeout(COMMANDS_LIMIT, provider.commands(&cwd))
                .await
                .ok()
                .flatten()
        }
        None => None,
    };
    let commands = match asked {
        Some(commands) => {
            let mut map = engine.commands.lock().unwrap_or_else(|p| p.into_inner());
            map.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(3600));
            map.insert(key, (std::time::Instant::now(), commands.clone()));
            commands
        }
        // It could not say just now: what it said last time here, else what the look at the
        // providers found (its commands in no particular folder).
        None => cached(false).unwrap_or_else(|| {
            engine
                .providers
                .info(&thread.provider_id)
                .map(|i| i.capabilities.slash_commands)
                .unwrap_or_default()
        }),
    };
    Ok(ThreadsCommandsResult { commands })
}

/// Forget a thread that has no folder of its own to clean up (a side chat).
async fn forget(engine: &Arc<Engine>, thread_id: &str) -> Result<(), ApiError> {
    engine.stop_actor(thread_id).await;
    engine.runs.stop(thread_id);
    engine.store.delete_thread(thread_id).await?;
    crate::attachments::remove(engine, thread_id).await;
    engine.events.emit::<ThreadRemoved>(&ThreadDeleted {
        thread_id: thread_id.to_owned(),
    });
    Ok(())
}

async fn side(engine: &Arc<Engine>, p: ThreadRef) -> Result<Thread, ApiError> {
    let parent = engine.thread(&p.thread_id).await?;
    if parent.side_of.is_some() {
        return Err(ApiError::invalid(
            "This is already a side chat. Start one from the thread it belongs to.",
        ));
    }
    let can = engine
        .providers
        .info(&parent.provider_id)
        .is_some_and(|i| i.capabilities.side_chat);
    if !can {
        return Err(ApiError::invalid(
            "This thread's agent can't branch a side chat off a conversation.",
        ));
    }
    // One side chat per thread: a new one replaces the old.
    for old in engine.store.side_threads(&parent.id).await? {
        forget(engine, &old.id).await?;
    }
    let now = now_ms();
    let thread = Thread {
        id: new_id(),
        project_id: parent.project_id.clone(),
        title: "Side chat".to_owned(),
        status: ThreadStatus::Idle,
        provider_id: parent.provider_id.clone(),
        model: parent.model.clone(),
        effort: parent.effort,
        mode: pp_protocol::Mode::Build,
        // It is there to answer, so anything that would change something asks first.
        access: Access::Supervised,
        workspace: parent.workspace.clone(),
        created_at: now,
        updated_at: now,
        archived: false,
        unread: false,
        usage: None,
        preview: None,
        side_of: Some(parent.id.clone()),
        waits_for: None,
        goal: None,
        helper: None,
    };
    engine.store.insert_thread(&thread).await?;
    engine.events.emit::<ThreadUpdated>(&thread);
    Ok(thread)
}

async fn fork(engine: &Arc<Engine>, p: ThreadsForkParams) -> Result<Thread, ApiError> {
    let parent = engine.thread(&p.thread_id).await?;
    if parent.side_of.is_some() {
        return Err(ApiError::invalid("A side chat can't be forked."));
    }
    let able = match engine.providers.get(&parent.provider_id) {
        Some(provider) => provider.probe().await.capabilities.fork,
        None => false,
    };
    if !able {
        return Err(ApiError::invalid(
            "This thread's agent can't pick a conversation up from an earlier point, so the thread can't be forked.",
        ));
    }
    let turns = engine.store.turns(&parent.id).await?;
    let turn = match &p.turn_id {
        Some(id) => turns.iter().find(|t| t.id == *id),
        // The last one that is over: a running turn has no end to fork from yet.
        None => turns.iter().rev().find(|t| t.completed_at.is_some()),
    }
    .ok_or_else(|| ApiError::invalid("There is nothing in this thread to fork from yet."))?;
    let (session, mark) = engine.store.turn_mark(&turn.id).await?.ok_or_else(|| {
        ApiError::invalid(
            "The thread can't be forked from there: that turn failed, or it is from before this app could fork. Fork from a later turn.",
        )
    })?;
    let now = now_ms();
    let thread = Thread {
        id: new_id(),
        project_id: parent.project_id.clone(),
        title: format!("{} (fork)", parent.title.trim_end_matches(" (fork)")),
        status: ThreadStatus::Idle,
        provider_id: parent.provider_id.clone(),
        model: parent.model.clone(),
        effort: parent.effort,
        mode: parent.mode,
        access: parent.access,
        workspace: parent.workspace.clone(),
        created_at: now,
        updated_at: now,
        archived: false,
        unread: false,
        usage: None,
        preview: parent.preview.clone(),
        side_of: None,
        waits_for: None,
        goal: None,
        helper: None,
    };
    engine.store.insert_thread(&thread).await?;
    engine
        .store
        .copy_history(&parent.id, &thread.id, &turn.id, new_id)
        .await?;
    engine
        .store
        .set_resume_token(&thread.id, Some(session))
        .await?;
    engine.store.set_resume_at(&thread.id, Some(mark)).await?;
    engine.events.emit::<ThreadUpdated>(&thread);
    crate::asks::refresh(engine, &thread.id).await;
    engine.thread(&thread.id).await
}

async fn rewind(engine: &Arc<Engine>, p: ThreadsRewindParams) -> Result<Empty, ApiError> {
    let thread = engine.thread(&p.thread_id).await?;
    let turns = engine.store.turns(&thread.id).await?;
    if !turns.iter().any(|t| t.id == p.before_turn_id) {
        return Err(ApiError::invalid(
            "That part of the conversation is gone already.",
        ));
    }
    // The agent's memory of what is removed goes with its session (refused while a turn runs).
    if let Some(tx) = engine.existing_actor(&thread.id) {
        ask(&tx, |reply| Cmd::Reset { reply }).await??;
    }
    super::checkpoints::rewind_conversation(engine, &thread, &p.before_turn_id, false).await?;
    let note = super::checkpoints::TAKEN_BACK.to_owned();
    super::checkpoints::tell_agent(engine, &thread.id, note).await;
    crate::asks::refresh(engine, &thread.id).await;
    Ok(Empty {})
}

async fn delete(engine: &Arc<Engine>, p: ThreadsDeleteParams) -> Result<Empty, ApiError> {
    let thread = engine.thread(&p.thread_id).await?;
    let project = engine.project(&thread.project_id).await?;
    // A fork works in its thread's folder: the folder goes only with the last thread in it.
    let shared = engine
        .store
        .threads(Some(&thread.project_id), true)
        .await?
        .iter()
        .any(|t| {
            t.id != thread.id
                && t.side_of.is_none()
                && t.helper.is_none()
                && t.workspace.path == thread.workspace.path
        });
    let remove_worktree = p.remove_worktree
        && thread.side_of.is_none()
        && thread.helper.is_none()
        && !shared
        && thread.workspace.kind == WorkspaceKind::Worktree;
    // Refused before anything is stopped or deleted: what a no leaves has to be whole.
    if remove_worktree && !p.force {
        pp_git::worktree_check(
            Path::new(&project.path),
            Path::new(&thread.workspace.path),
            thread.workspace.branch.as_deref(),
        )
        .await?;
    }
    // Everything that works in its folder, or for it, before anything is taken away.
    let sides = engine.store.side_threads(&thread.id).await?;
    let runs = engine.store.helper_threads(&thread.id).await?;
    for t in std::iter::once(&thread).chain(&sides).chain(&runs) {
        engine.stop_actor(&t.id).await;
    }
    // The folder first: a program that still has it open is the last thing that can refuse.
    if remove_worktree {
        let worktree = Path::new(&thread.workspace.path);
        pp_git::worktree_remove(
            Path::new(&project.path),
            worktree,
            thread.workspace.branch.as_deref(),
            p.force,
        )
        .await?;
        // A worktree is this thread's alone, and so are its saved points.
        if let Err(e) = engine.checkpoints.forget(worktree).await {
            tracing::debug!("saved points of {} not forgotten: {e}", worktree.display());
        }
    }
    // Its agent's tools for the preview go with it: the secret, and the file that held it.
    engine.agent_preview.forget(&thread.id);
    engine.runs.clear(engine, &thread);
    let tools = engine
        .data_dir
        .join("agent-tools")
        .join(format!("{}.json", thread.id));
    let _ = tokio::fs::remove_file(tools).await;
    // Its side chat goes with it, and so do its helpers' runs.
    for side in sides {
        forget(engine, &side.id).await?;
    }
    for run in runs {
        forget(engine, &run.id).await?;
        // A run's own copy of the project goes with it, unless it holds work that is in no
        // commit or on no other branch: that is left where it is.
        if run.workspace.kind == WorkspaceKind::Worktree
            && run.workspace.path != thread.workspace.path
        {
            let (repo, copy) = (Path::new(&project.path), Path::new(&run.workspace.path));
            match pp_git::worktree_remove(repo, copy, run.workspace.branch.as_deref(), false).await
            {
                Ok(()) => {
                    let _ = engine.checkpoints.forget(copy).await;
                }
                Err(e) => tracing::info!(
                    "a helper's copy at {} was kept: {}",
                    copy.display(),
                    e.message
                ),
            }
        }
    }
    engine.store.delete_thread(&thread.id).await?;
    crate::attachments::remove(engine, &thread.id).await;
    engine.events.emit::<ThreadRemoved>(&ThreadDeleted {
        thread_id: thread.id,
    });
    Ok(Empty {})
}

/// A project's Main thread: in the project's own folder, on the project's agent and model.
pub(crate) async fn create_main(
    engine: &Arc<Engine>,
    project: &Project,
) -> Result<Thread, ApiError> {
    create(
        engine,
        ThreadsCreateParams {
            project_id: project.id.clone(),
            provider_id: None,
            model: None,
            effort: project.setup.orchestrator_effort,
            mode: None,
            access: None,
            workspace: Some(NewWorkspace::Local),
            title: Some("Main".to_owned()),
        },
    )
    .await
}
