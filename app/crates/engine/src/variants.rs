//! Variants: several versions of one piece of work, made side by side for the person to
//! choose between.
//!
//! The coordinating agent asks for them with one tool call. Each version is made by a
//! helper in a copy of the project of its own, so none sees or disturbs another. When a
//! helper is done it takes real pictures of its version (the `look` tool with `keep`), and
//! those are kept with the version. The versions and their pictures are one item on the
//! coordinator's timeline; the coordinator is told once, when all of them are ready.
//!
//! The person picks one, asks for a mix, or drops them all. Picking one puts the others
//! away: their copies are removed and their chats archived. Nothing is merged here: the
//! coordinator merges the chosen one as it would any helper's work.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use pp_protocol::api::team::Helper;
use pp_protocol::api::threads::{Thread, ThreadItem, ThreadItemEvent, WorkspaceKind};
use pp_protocol::timeline::{
    ItemKind, VariantOption, VariantPicture, VariantState, VariantsState, MAX_VARIANTS,
};
use serde_json::Value;

use crate::actor::Cmd;
use crate::core::Engine;
use crate::util::clip;

/// What the timeline says a turn is for, when the app tells the coordinator the versions
/// are ready, or what the person chose.
pub const READY_NOTICE: &str = "The versions are ready to choose from.";
pub const CHOSEN_NOTICE: &str = "You chose among the versions.";
const WATCH: Duration = Duration::from_secs(10 * 60);
/// The most pictures kept for one version.
const MOST_PICTURES: usize = 8;

fn folder(engine: &Engine, run: &str) -> PathBuf {
    engine.data_dir.join("variants").join(run)
}

/// A run's id, or a picture's `<run>/<n>`, is only ever letters, digits and dashes.
fn plain(word: &str) -> bool {
    !word.is_empty()
        && word.len() <= 80
        && word.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn job(brief: &str, n: usize, of: usize, direction: Option<&str>) -> String {
    let own = match direction {
        Some(d) => format!("The direction for your version: {d}\n"),
        None => "Take a direction of your own: the versions should differ in a way the person can see (layout, emphasis, visual approach), not be three copies of one idea.\n".to_owned(),
    };
    format!(
        "You are making version {n} of {of} of the same piece of work. Other helpers are making the other versions at the same time, each in a copy of the project of its own; the person will look at all of them side by side and choose one.\n\n\
         What to make:\n{brief}\n\n{own}\n\
         When your version works:\n\
         1. Call the run tool of the project server: it starts the app from your copy on a port of its own and gives you the address. Only if it says the project has no way to run set, start the app's dev server yourself, in the background, on a port nobody else will use (well away from the usual one).\n\
         2. Call the look tool of the project server with keep: true on the page that shows your version, at the desktop and phone sizes (and in both themes if the app has a dark theme). Those pictures are what the person compares, so make sure they show your work; look at them yourself first and fix what is off.\n\
         3. Call the stop tool (or stop the dev server you started yourself).\n\
         4. Commit your work, and answer in two or three sentences: the idea behind your version, and what the person should notice in it."
    )
}

/// Change the versions' item in place and tell the UI. `None` when it is gone.
async fn change<F>(engine: &Engine, item_id: &str, f: F) -> Option<ItemKind>
where
    F: FnOnce(&mut Vec<VariantOption>, &mut VariantsState),
{
    let _held = engine.variants_lock.lock().await;
    let mut item = engine.store.item(item_id).await.ok().flatten()?;
    let ItemKind::Variants { options, state, .. } = &mut item.kind else {
        return None;
    };
    f(options, state);
    if let Err(e) = engine.store.update_item(&item).await {
        tracing::error!("a set of versions was not kept: {e}");
        return None;
    }
    let kind = item.kind.clone();
    let thread_id = item.thread_id.clone();
    engine.events.emit::<ThreadItem>(&ThreadItemEvent {
        thread_id: thread_id.clone(),
        item,
    });
    crate::asks::refresh(engine, &thread_id).await;
    Some(kind)
}

/// The tool: start the versions and show them. Answers what the coordinator is told.
pub async fn start(
    engine: &Arc<Engine>,
    parent_id: &str,
    team: &[Helper],
    args: &Value,
) -> Result<String, String> {
    let parent = engine
        .thread(parent_id)
        .await
        .map_err(|e| e.message.clone())?;
    let text = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let brief = text("brief").ok_or("Say what to make: \"brief\" is missing.")?;
    if !engine
        .project(&parent.project_id)
        .await
        .map(|p| p.is_git)
        .unwrap_or(false)
    {
        return Err("Versions are each made in a copy of the project, and this project's folder is not a git repository. Hand the work to one helper instead.".into());
    }
    let words = |key: &str| -> Vec<String> {
        args.get(key)
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    };
    let directions = words("directions");
    let named = words("helpers");
    let count = if !named.is_empty() {
        named.len()
    } else if !directions.is_empty() {
        directions.len()
    } else {
        args.get("count").and_then(Value::as_u64).unwrap_or(2) as usize
    };
    if !(2..=MAX_VARIANTS).contains(&count) {
        return Err(format!(
            "Versions come in sets of 2 to {MAX_VARIANTS}. For one version, hand the work to a helper with delegate."
        ));
    }
    if team.is_empty() {
        return Err("The team has no helpers to make versions with.".into());
    }
    // Who makes each: the helpers named, else the team's in turn.
    let mut makers = Vec::new();
    for i in 0..count {
        let helper = match named.get(i) {
            Some(name) => team.iter().find(|h| &h.name == name).ok_or_else(|| {
                format!(
                    "There is no helper called \"{name}\". The team's helpers are: {}.",
                    team.iter()
                        .map(|h| h.name.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                )
            })?,
            None => &team[i % team.len()],
        };
        makers.push(helper.clone());
    }
    let (policy, _) = crate::team::policy_of(engine, &parent).await;
    let _held = engine.team_lock(&parent.id).await;
    crate::plan_limit::hold(engine, &parent).await?;
    let plan = crate::team::step_arg(engine, &parent, args).await?;
    let working = crate::team::working(engine, &parent).await;
    if working + count > policy.helpers_at_once as usize {
        return Err(format!(
            "Not started: {count} versions need {count} helpers at once, {working} are working already, and the person allows {} at once in this project. Ask for fewer versions, wait, or tell the person they can raise the limit in the project's setup.",
            policy.helpers_at_once
        ));
    }

    let mut options = Vec::new();
    let mut runs = Vec::new();
    for (i, mut helper) in makers.into_iter().enumerate() {
        // Each version in a copy of its own, whatever the helper is set to elsewhere.
        helper.own_copy = true;
        let direction = directions.get(i).cloned();
        let name = helper.name.clone();
        let task = job(&brief, i + 1, count, direction.as_deref());
        let label = match &direction {
            Some(d) => format!("Version {}: {d}", i + 1),
            None => format!("Version {} of {count}", i + 1),
        };
        match crate::team::start_job(engine, &parent, helper, &task, &label).await {
            Ok((thread, turn)) => {
                let plan = plan.clone();
                let thread = crate::team::set_on_run(engine, thread, |h| h.plan = plan).await;
                options.push(VariantOption {
                    run: thread.id.clone(),
                    helper: name,
                    direction,
                    state: VariantState::Working,
                    note: None,
                    pictures: Vec::new(),
                });
                runs.push((thread, turn));
            }
            Err(why) => {
                // What was started is not left running for a set that will not be shown.
                for (thread, _) in &runs {
                    crate::team::stop_run(engine, &thread.id).await;
                }
                return Err(format!("Version {} could not be started: {why}", i + 1));
            }
        }
    }
    let tx = engine.actor(parent_id).map_err(|e| e.message.clone())?;
    let (reply, shown) = tokio::sync::oneshot::channel();
    let kind = Box::new(ItemKind::Variants {
        brief: clip(&brief, 2000),
        options,
        state: VariantsState::Open,
    });
    let lost = "The versions could not be shown.".to_owned();
    let sent = tx.send(Cmd::ShowItem { kind, reply }).await;
    let item = match sent {
        Ok(()) => shown.await.unwrap_or(Err(lost)),
        Err(_) => Err(lost),
    };
    let item_id = match item {
        Ok(id) => id,
        Err(why) => {
            // Nobody could choose among them.
            for (thread, _) in &runs {
                put_away(engine, &parent, &thread.id).await;
            }
            return Err(why);
        }
    };
    follow(engine.clone(), parent, item_id, runs);
    Ok(format!(
        "{count} versions are being made, each by a helper in a copy of its own. They are shown to the person as they come in, with real pictures, and the person chooses. \
         Do not wait for them, do not merge any, and do not describe them yet: tell the person in a line that {count} versions are on the way, and end your turn. You are told when all are ready, and again when the person has chosen."
    ))
}

/// Follow each version to the end of its helper's turn, then tell the coordinator once.
fn follow(engine: Arc<Engine>, parent: Thread, item_id: String, runs: Vec<(Thread, String)>) {
    tokio::spawn(async move {
        let waits = runs.into_iter().map(|(thread, turn)| {
            let (engine, parent, item_id) = (engine.clone(), parent.clone(), item_id.clone());
            async move {
                let result = loop {
                    match crate::team::await_run(&engine, &parent, &thread, &turn, WATCH).await {
                        Ok(text) if text.starts_with(crate::team::STILL_WORKING) => continue,
                        other => break other,
                    }
                };
                let run = thread.id.clone();
                change(&engine, &item_id, |options, _| {
                    if let Some(option) = options.iter_mut().find(|o| o.run == run) {
                        match &result {
                            Ok(answer) => {
                                option.state = VariantState::Ready;
                                // The helper's own words, without the app's notes on the branch.
                                let said = answer.split("\n[run \"").next().unwrap_or(answer);
                                option.note = Some(clip(said, 800));
                            }
                            Err(why) => {
                                option.state = VariantState::Failed;
                                option.note = Some(clip(why, 400));
                            }
                        }
                    }
                })
                .await;
            }
        });
        futures::future::join_all(waits).await;
        let Some(ItemKind::Variants { options, state, .. }) = engine
            .store
            .item(&item_id)
            .await
            .ok()
            .flatten()
            .map(|i| i.kind)
        else {
            return;
        };
        // Chosen or dropped while they were still at work: nothing more to say.
        if state != VariantsState::Open {
            return;
        }
        let lines: Vec<String> = options
            .iter()
            .enumerate()
            .map(|(i, o)| {
                format!(
                    "- Version {} by {} (run \"{}\"): {}{}",
                    i + 1,
                    o.helper,
                    o.run,
                    match o.state {
                        VariantState::Ready => "ready",
                        VariantState::Failed => "failed",
                        VariantState::Working => "still working",
                    },
                    o.note
                        .as_deref()
                        .map(|n| format!(". {}", clip(n, 300)))
                        .unwrap_or_default()
                )
            })
            .collect();
        let note = format!(
            "[This message is from the app, not typed by the person. The versions you asked for are done:\n{}\n\n\
             The person sees them side by side with their pictures and chooses there. Tell the person in a line or two that they are ready to choose from; say nothing about which is better unless asked. \
             Merge nothing: you are told what the person chose.]",
            lines.join("\n")
        );
        tell(&engine, &parent.id, note, READY_NOTICE).await;
    });
}

async fn tell(engine: &Arc<Engine>, parent_id: &str, note: String, notice: &str) -> bool {
    match engine.actor(parent_id) {
        Ok(tx) => tx
            .send(Cmd::HelperNews {
                note,
                notice: notice.to_owned(),
            })
            .await
            .is_ok(),
        Err(_) => false,
    }
}

/// A helper's turn has ended after the one its version was first made in (it was picked up
/// again after a restart, or sent back): its version is ready to be chosen now.
pub async fn run_ended(engine: &Engine, run: &Thread) {
    let Some(helper) = &run.helper else {
        return;
    };
    let Ok(items) = engine.store.items(&helper.of).await else {
        return;
    };
    let Some(item) = items.into_iter().rev().find(|i| {
        matches!(&i.kind, ItemKind::Variants { options, state, .. }
            if *state == VariantsState::Open
                && options.iter().any(|o| o.run == run.id && o.state == VariantState::Failed))
    }) else {
        return;
    };
    let said = engine.store.items(&run.id).await.ok().and_then(|items| {
        items.into_iter().rev().find_map(|i| match i.kind {
            ItemKind::AssistantMessage { text } if !text.trim().is_empty() => Some(text),
            _ => None,
        })
    });
    let id = run.id.clone();
    change(engine, &item.id, move |options, _| {
        if let Some(o) = options.iter_mut().find(|o| o.run == id) {
            o.state = VariantState::Ready;
            o.note = said.map(|s| clip(&s, 800));
        }
    })
    .await;
}

/// At start-up: versions that were being made when the app closed are followed by nobody any
/// more. They are shown as not finished, so that the others can be chosen; one that is
/// picked up again becomes ready when it ends ([`run_ended`]).
pub async fn after_restart(engine: &Engine) {
    let Ok(threads) = engine.store.threads(None, true).await else {
        return;
    };
    let leaders: std::collections::HashSet<String> = threads
        .iter()
        .filter_map(|t| t.helper.as_ref().map(|h| h.of.clone()))
        .collect();
    for leader in leaders {
        let Ok(items) = engine.store.items(&leader).await else {
            continue;
        };
        for item in items {
            let unfinished = matches!(&item.kind, ItemKind::Variants { options, state, .. }
                if *state == VariantsState::Open
                    && options.iter().any(|o| o.state == VariantState::Working));
            if !unfinished {
                continue;
            }
            change(engine, &item.id, |options, _| {
                for o in options
                    .iter_mut()
                    .filter(|o| o.state == VariantState::Working)
                {
                    o.state = VariantState::Failed;
                    o.note = Some("The app was closed while this one was being made.".into());
                }
            })
            .await;
        }
    }
}

/// Keep the pictures a helper took of its version, when its run is one of a set that is
/// still open. Answers how many were kept; `None` when the run is not making a version.
pub async fn keep_pictures(
    engine: &Engine,
    run: &Thread,
    taken: &[crate::look::Picture],
) -> Option<usize> {
    use base64::Engine as _;
    let parent = &run.helper.as_ref()?.of;
    let items = engine.store.items(parent).await.ok()?;
    let item = items.iter().rev().find(|i| {
        matches!(&i.kind, ItemKind::Variants { options, state, .. }
            if *state == VariantsState::Open && options.iter().any(|o| o.run == run.id))
    })?;
    let dir = folder(engine, &run.id);
    tokio::fs::create_dir_all(&dir).await.ok()?;
    let mut kept = Vec::new();
    // A picture from part-way through some steps is for the helper, not for comparing.
    for p in taken
        .iter()
        .filter(|p| p.after_step.is_none() && p.part.is_none())
    {
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&p.data) else {
            continue;
        };
        // One picture for each size and theme: a later look replaces an earlier one.
        let name = format!("{}-{}", p.size.name, p.theme.word());
        if tokio::fs::write(dir.join(format!("{name}.jpg")), bytes)
            .await
            .is_err()
        {
            continue;
        }
        kept.push(VariantPicture {
            id: format!("{}/{name}", run.id),
            size: p.size.name.to_owned(),
            theme: p.theme.word().to_owned(),
            width: p.size.width,
            height: p.size.height,
        });
    }
    let (run_id, count) = (run.id.clone(), kept.len());
    change(engine, &item.id, move |options, _| {
        if let Some(option) = options.iter_mut().find(|o| o.run == run_id) {
            for picture in kept {
                option.pictures.retain(|p| p.id != picture.id);
                option.pictures.push(picture);
            }
            // Desktop before phone, light before dark: the order they are compared in.
            option
                .pictures
                .sort_by_key(|p| (std::cmp::Reverse(p.width), p.theme != "light"));
            option.pictures.truncate(MOST_PICTURES);
        }
    })
    .await?;
    Some(count)
}

/// What a helper making a version may do without asking, beyond what the person allowed
/// the team: look, change files in its own copy, and commit there. Starting a server,
/// installing anything and reaching the network still ask. Empty for any other thread.
pub async fn make_grants(engine: &Engine, thread: &Thread) -> Vec<String> {
    let Some(helper) = &thread.helper else {
        return Vec::new();
    };
    let making = engine
        .store
        .items(&helper.of)
        .await
        .map(|items| {
            items.iter().any(|i| {
                matches!(&i.kind, ItemKind::Variants { options, state, .. }
                    if *state == VariantsState::Open && options.iter().any(|o| o.run == thread.id))
            })
        })
        .unwrap_or(false);
    if !making {
        return Vec::new();
    }
    [
        crate::grants::LOOK,
        crate::grants::EDITS,
        "cmd:git add",
        "cmd:git commit",
    ]
    .iter()
    .map(|g| (*g).to_owned())
    .collect()
}

/// One kept picture, as base64 JPEG.
pub async fn picture(engine: &Engine, thread_id: &str, picture_id: &str) -> Option<String> {
    use base64::Engine as _;
    let (run, name) = picture_id.split_once('/')?;
    if !plain(run) || !plain(name) {
        return None;
    }
    // Only a picture of a version shown in this thread.
    let shown = engine.store.items(thread_id).await.ok()?.iter().any(|i| {
        matches!(&i.kind, ItemKind::Variants { options, .. }
                if options.iter().any(|o| o.pictures.iter().any(|p| p.id == picture_id)))
    });
    if !shown {
        return None;
    }
    let bytes = tokio::fs::read(folder(engine, run).join(format!("{name}.jpg")))
        .await
        .ok()?;
    Some(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Put a version that was not chosen away: its helper stopped, its copy removed, its chat
/// archived. Its pictures stay with the item.
async fn put_away(engine: &Arc<Engine>, parent: &Thread, run: &str) {
    let Ok(Some(thread)) = engine.store.thread(run).await else {
        return;
    };
    crate::team::stop_run(engine, run).await;
    engine.stop_actor(run).await;
    if thread.workspace.kind == WorkspaceKind::Worktree
        && thread.workspace.path != parent.workspace.path
    {
        if let Err(e) = pp_git::worktree_remove(
            Path::new(&parent.workspace.path),
            Path::new(&thread.workspace.path),
            thread.workspace.branch.as_deref(),
            // Not chosen: what is in it is not wanted.
            true,
        )
        .await
        {
            tracing::debug!("a version's copy was not removed: {}", e.message);
        }
    }
    let _ = engine.change_thread(run, |t| t.archived = true).await;
}

/// The person's choice. Err is in words for the person.
pub async fn answer(
    engine: &Arc<Engine>,
    thread_id: &str,
    item_id: &str,
    choice: pp_protocol::api::team::VariantAnswer,
) -> Result<(), String> {
    use pp_protocol::api::team::VariantAnswer;
    let gone = "Those versions aren't there any more.";
    let parent = engine.thread(thread_id).await.map_err(|e| e.message)?;
    let item = engine
        .store
        .item(item_id)
        .await
        .ok()
        .flatten()
        .filter(|i| i.thread_id == parent.id)
        .ok_or(gone)?;
    let ItemKind::Variants { options, state, .. } = &item.kind else {
        return Err(gone.into());
    };
    if *state != VariantsState::Open {
        return Err("You have chosen among these already.".into());
    }
    let options = options.clone();
    let list = |skip: Option<&str>| {
        options
            .iter()
            .enumerate()
            .filter(|(_, o)| Some(o.run.as_str()) != skip)
            .map(|(i, o)| format!("version {} by {} (run \"{}\")", i + 1, o.helper, o.run))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let mut away: Vec<String> = Vec::new();
    let (next, note) = match choice {
        VariantAnswer::Pick { run } => {
            let (n, chosen) = options
                .iter()
                .enumerate()
                .find(|(_, o)| o.run == run)
                .ok_or("That version is not one of these.")?;
            if chosen.state != VariantState::Ready {
                return Err("That version is not ready to be chosen.".into());
            }
            away.extend(options.iter().map(|o| o.run.clone()).filter(|r| *r != run));
            (
                VariantsState::Picked { run: run.clone() },
                format!(
                    "[This message is from the app, not typed by the person. The person chose version {} by {} (run \"{run}\"). The other versions have been put away and cannot be merged.\n\n\
                     Bring the chosen one in as you would any helper's work: have it checked if it matters, then merge it with the merge tool, and tell the person it is in.]",
                    n + 1,
                    chosen.helper
                ),
            )
        }
        VariantAnswer::Mix { text } => {
            let text = text.trim().to_owned();
            if text.is_empty() {
                return Err("Say what to take from which version.".into());
            }
            (
                VariantsState::MixAsked { text: text.clone() },
                format!(
                    "[This message is from the app, not typed by the person. The person looked at the versions ({}) and wants parts of several put together. In their words:\n{text}\n\n\
                     Hand a follow-up to the run whose version is the best base (delegate with its run), telling it exactly what to take from the others; each version is on its own branch, which that helper can read with git. Merge nothing until the person has seen the result.]",
                    list(None)
                ),
            )
        }
        VariantAnswer::Drop => {
            away.extend(options.iter().map(|o| o.run.clone()));
            (
                VariantsState::Dropped,
                "[This message is from the app, not typed by the person. The person wants none of the versions: they have all been put away. Say so in a line and ask what they want instead.]".to_owned(),
            )
        }
    };
    // The choice is made before anything is put away, and only once: of two answers at the
    // same moment the second must not take away what the first chose.
    let mut first = false;
    change(engine, item_id, |_, state| {
        if *state == VariantsState::Open {
            *state = next;
            first = true;
        }
    })
    .await
    .ok_or(gone)?;
    if !first {
        return Err("You have chosen among these already.".into());
    }
    for run in &away {
        put_away(engine, &parent, run).await;
    }
    if !tell(engine, &parent.id, note, CHOSEN_NOTICE).await {
        return Err("The agent could not be told. Send it a message saying what you chose.".into());
    }
    Ok(())
}
