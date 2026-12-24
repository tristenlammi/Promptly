//! The end of a job: a card that says what was done, for the person to try it and to push
//! it from there, in place of a long message that leaves them to find out how.
//!
//! The coordinating agent makes it with the `finish` tool, which lets it say what nobody has
//! tried. When a plan's last step is in and the turn ends without it, the app makes the card
//! itself: a plan never just stops.

use std::path::Path;
use std::sync::Arc;

use pp_protocol::api::threads::{Thread, ThreadStatus};
use pp_protocol::timeline::{DoneStep, Item, ItemKind, PlanStep};
use serde_json::Value;

use crate::actor::Cmd;
use crate::core::Engine;
use crate::util::{clip, now_ms};

/// How long after a plan's last step came in the app still makes its card.
const JUST_NOW_MS: i64 = 2 * 60 * 60 * 1000;

/// The parts of a plan as they stand: who did each, and whether it is in the project.
pub async fn parts(engine: &Engine, item: &Item, steps: &[PlanStep]) -> Vec<DoneStep> {
    let runs = engine
        .store
        .helper_threads(&item.thread_id)
        .await
        .unwrap_or_default();
    let here = engine
        .store
        .thread(&item.thread_id)
        .await
        .ok()
        .flatten()
        .map(|t| t.workspace.path);
    let is_in = |t: &Thread| {
        let merged = t.helper.as_ref().is_some_and(|h| h.merged_at.is_some());
        // One that works in the project's own folder has nothing to merge.
        let in_place = Some(&t.workspace.path) == here.as_ref()
            && t.status == ThreadStatus::Idle
            && t.preview.is_some();
        merged || in_place
    };
    steps
        .iter()
        .enumerate()
        .map(|(i, step)| {
            let mut of: Vec<&Thread> = runs
                .iter()
                .filter(|t| {
                    t.helper
                        .as_ref()
                        .and_then(|h| h.plan.as_ref())
                        .is_some_and(|p| p.item_id == item.id && p.step == i as u32 + 1)
                })
                .collect();
            of.sort_by_key(|t| t.created_at);
            // Of several versions, or a second try, the one that was brought in.
            let run = of
                .iter()
                .rev()
                .find(|t| is_in(t))
                .or_else(|| of.last())
                .copied();
            DoneStep {
                title: step.title.clone(),
                helper: run
                    .and_then(|t| t.helper.as_ref())
                    .map_or_else(|| step.helper.clone(), |h| h.name.clone()),
                run: run.map(|t| t.id.clone()),
                done: run.is_some_and(is_in),
            }
        })
        .collect()
}

/// The plan a thread is carrying out, when its card has not been shown yet.
async fn unfinished(engine: &Engine, thread_id: &str) -> Option<(Item, Vec<DoneStep>)> {
    let (item, steps) = crate::plan_limit::under_way(engine, thread_id).await?;
    let shown = engine
        .store
        .last_of_kind(thread_id, "job_done")
        .await
        .ok()
        .flatten()
        .is_some_and(
            |i| matches!(&i.kind, ItemKind::JobDone { plan: Some(p), .. } if *p == item.id),
        );
    if shown {
        return None;
    }
    let parts = parts(engine, &item, &steps).await;
    Some((item, parts))
}

/// The card the app makes itself as a turn ends: every step of the plan is in, nobody works
/// on, and its agent has not made one.
pub async fn due(engine: &Engine, thread: &Thread) -> Option<ItemKind> {
    if !crate::team::led(engine, thread).await || crate::team::working(engine, thread).await > 0 {
        return None;
    }
    let (item, steps) = unfinished(engine, &thread.id).await?;
    if !steps.iter().all(|s| s.done) {
        return None;
    }
    // A plan that was over long ago is not news with whatever is asked next.
    let mut last = 0;
    for run in steps.iter().filter_map(|s| s.run.as_ref()) {
        if let Ok(Some(t)) = engine.store.thread(run).await {
            let merged = t.helper.as_ref().and_then(|h| h.merged_at);
            last = last.max(merged.unwrap_or(t.updated_at));
        }
    }
    (now_ms() - last < JUST_NOW_MS).then_some(ItemKind::JobDone {
        plan: Some(item.id),
        summary: None,
        steps,
        not_tried: Vec::new(),
    })
}

/// What a coordinator is told with the merge that brought its plan's last step in.
pub async fn last_step_in(engine: &Engine, thread: &Thread) -> Option<String> {
    let (_, steps) = unfinished(engine, &thread.id).await?;
    let said = "\n\n[That was the last step of the plan. Before you tell the person: start the whole app from your folder with the run tool (restart: true) and go through what was built with the look tool, as the person would; send what is wrong back. Then call finish: it shows the person what was done, with buttons to try it and to push it. Leave the app running for them. Anything only they can decide goes through the ask tool.]";
    steps.iter().all(|s| s.done).then(|| said.to_owned())
}

/// The `finish` tool.
pub async fn finish(engine: &Arc<Engine>, thread_id: &str, args: &Value) -> Result<String, String> {
    let thread = engine.thread(thread_id).await.map_err(|e| e.message)?;
    let summary = args
        .get("summary")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or(
            "Say what the person has now that they did not have before: \"summary\" is missing.",
        )?;
    if crate::team::working(engine, &thread).await > 0 {
        return Err("Helpers are still working. Call finish when their work is in.".into());
    }
    let not_tried: Vec<String> = args
        .get("not_tried")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|s| clip(s, 300))
        .filter(|s| !s.is_empty())
        .take(12)
        .collect();
    let (plan, steps) = match unfinished(engine, thread_id).await {
        Some((item, steps)) => (Some(item.id), steps),
        None => (None, Vec::new()),
    };
    let left: Vec<String> = steps
        .iter()
        .filter(|s| !s.done)
        .map(|s| format!("\"{}\"", s.title))
        .collect();
    let left_out = args
        .get("left_out")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if !left.is_empty() && !left_out {
        return Err(format!(
            "Not yet: the work of {} is not in the project. Bring it in first. If it was left out on purpose, call finish again with left_out: true and say why in the summary.",
            left.join(", ")
        ));
    }
    let tx = engine.actor(thread_id).map_err(|e| e.message)?;
    let (reply, shown) = tokio::sync::oneshot::channel();
    let lost = || "The card could not be shown.".to_owned();
    tx.send(Cmd::ShowItem {
        kind: Box::new(ItemKind::JobDone {
            plan,
            summary: Some(clip(summary, 1500)),
            steps,
            not_tried,
        }),
        reply,
    })
    .await
    .map_err(|_| lost())?;
    shown.await.map_err(|_| lost())??;
    let folder = Path::new(&thread.workspace.path);
    let running = engine.runs.url_of(thread_id);
    let open = match running {
        Some(url) => format!(" The app is running for them at {url}: leave it running."),
        None if folder.join("index.html").is_file() => String::new(),
        None => match engine.runs.unknown(engine, &thread).await {
            Some(why) => format!(" {why}"),
            None => " Start the app with the run tool, if there is one to start, and leave it running for them.".to_owned(),
        },
    };
    Ok(format!(
        "Shown to the person, with buttons to try it and to push it.{open} End your turn with one or two sentences: do not repeat the list, and do not ask whether to push."
    ))
}
