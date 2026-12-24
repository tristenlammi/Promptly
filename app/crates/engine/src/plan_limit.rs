//! The person's limit for one plan: how much of a subscription's week it may use before no
//! more of it is handed out without their word.
//!
//! What a plan uses is read off the agents' own weekly meters, the only figure that says how
//! much of a subscription is gone. They count everything done with that subscription, so what
//! they rose by while nobody of the team worked is left out ([`look`]'s `count`). A helper
//! that is at work when the limit is reached finishes, and its work is still read and merged.

use std::sync::Arc;

use pp_protocol::api::threads::{Thread, ThreadItem, ThreadItemEvent};
use pp_protocol::timeline::{Item, ItemKind, PlanLimit, PlanMeter, PlanState, PlanStep};
use pp_protocol::ApiError;

use crate::actor::Cmd;
use crate::core::Engine;
use crate::util::now_ms;

const WEEK_MIN: u32 = 7 * 24 * 60;
/// A meter's reset time is given anew each time, and may differ by moments.
const SAME_WEEK_MS: i64 = 60 * 60 * 1000;

/// What the timeline says a turn is for, when the person let a plan go on.
const GO_ON_NOTICE: &str = "You let the plan go on.";

/// The plan a thread is carrying out: its last one, when that was started.
pub async fn under_way(engine: &Engine, thread_id: &str) -> Option<(Item, Vec<PlanStep>)> {
    let item = engine
        .store
        .last_of_kind(thread_id, "team_plan")
        .await
        .ok()
        .flatten()?;
    let steps = match &item.kind {
        ItemKind::TeamPlan {
            steps,
            state: PlanState::Started,
            ..
        } => steps.clone(),
        _ => return None,
    };
    Some((item, steps))
}

/// Whether every step of a plan is done: what is handed out after that is not its work.
async fn finished(engine: &Engine, item: &Item, steps: &[PlanStep]) -> bool {
    crate::done::parts(engine, item, steps)
        .await
        .iter()
        .all(|s| s.done)
}

/// The weekly meters of the agents a thread works with, as they stand.
async fn weeks(engine: &Engine, thread: &Thread) -> Vec<PlanMeter> {
    let mut agents: std::collections::HashSet<String> = crate::team::team_for(engine, thread)
        .await
        .into_iter()
        .map(|h| h.provider_id)
        .collect();
    agents.insert(thread.provider_id.clone());
    let now = now_ms();
    let known = engine.limits.lock().unwrap_or_else(|p| p.into_inner());
    let mut out: Vec<PlanMeter> = known
        .values()
        .filter(|(l, _)| agents.contains(&l.provider_id))
        .flat_map(|(l, _)| l.windows.iter().map(|w| (l.provider_id.clone(), w)))
        .filter(|(_, w)| w.minutes.is_some_and(|m| m >= WEEK_MIN))
        .filter(|(_, w)| w.resets_at.is_none_or(|at| at > now))
        .filter_map(|(provider_id, w)| {
            Some(PlanMeter {
                provider_id,
                label: w.label.clone(),
                at: w.used_percent?,
                resets_at: w.resets_at,
                rose: 0.0,
            })
        })
        .collect();
    out.sort_by(|a, b| (&a.provider_id, &a.label).cmp(&(&b.provider_id, &b.label)));
    out
}

/// Take the meters as they stand now into what a plan has seen of them. `count`: what they
/// rose by since is the plan's.
fn advance(seen: &mut Vec<PlanMeter>, now: Vec<PlanMeter>, count: bool) {
    for n in now {
        let Some(m) = seen
            .iter_mut()
            .find(|m| m.provider_id == n.provider_id && m.label == n.label)
        else {
            // First heard of: nothing to compare it with yet.
            seen.push(n);
            continue;
        };
        let new_week = match (m.resets_at, n.resets_at) {
            (Some(was), Some(is)) => is > was + SAME_WEEK_MS,
            _ => n.at < m.at,
        };
        let rose = if new_week { n.at } else { n.at - m.at };
        if count {
            m.rose += rose.max(0.0);
        }
        m.at = n.at;
        m.resets_at = n.resets_at;
    }
}

async fn keep(engine: &Engine, item: Item) {
    if let Err(e) = engine.store.update_item(&item).await {
        tracing::error!("a plan's limit was not kept: {e}");
        return;
    }
    let thread_id = item.thread_id.clone();
    engine.events.emit::<ThreadItem>(&ThreadItemEvent {
        thread_id: thread_id.clone(),
        item,
    });
    crate::asks::refresh(engine, &thread_id).await;
}

/// Weigh the plan a thread is carrying out against the person's limit, as the meters stand
/// now, and keep the outcome with the plan. `None` when there is no such plan or limit.
pub async fn look(engine: &Engine, thread: &Thread, count: bool) -> Option<PlanLimit> {
    let each = crate::team::policy_of(engine, thread)
        .await
        .0
        .plan_limit_percent?;
    let _held = engine.plan_lock.lock().await;
    let (mut item, steps) = under_way(engine, &thread.id).await?;
    let now = weeks(engine, thread).await;
    let done = finished(engine, &item, &steps).await;
    let ItemKind::TeamPlan { limit, .. } = &mut item.kind else {
        return None;
    };
    let was = limit.clone();
    let mut l = limit.take().unwrap_or(PlanLimit {
        percent: each,
        each,
        used: 0.0,
        paused: false,
        meters: Vec::new(),
    });
    if !done {
        advance(&mut l.meters, now, count);
    }
    // The person changed the number: what they had added to the old one stays added.
    l.percent = (l.percent + each).saturating_sub(l.each).max(1);
    l.each = each;
    l.used = l.meters.iter().map(|m| m.rose).fold(0.0, f64::max);
    l.paused = !done && l.used >= f64::from(l.percent);
    *limit = Some(l.clone());
    if was.as_ref() != Some(&l) {
        keep(engine, item).await;
    }
    Some(l)
}

/// No new work for a plan that has used what the person allows it.
pub async fn hold(engine: &Engine, thread: &Thread) -> Result<(), String> {
    match look(engine, thread, true).await {
        Some(l) if l.paused => Err(format!(
            "Not started: the plan has used {:.0}% of a subscription's week, and the person allows one plan {}% in this project. \
             They see this in the app and are asked whether it may go on. Hand out nothing more now: say in a line that the plan is waiting for them, and end your turn. You are told when they let it go on. Helpers that are working finish what they do, and you merge that as usual.",
            l.used, l.percent
        )),
        _ => Ok(()),
    }
}

async fn tell_go_on(engine: &Arc<Engine>, thread_id: &str, percent: u32) -> Result<(), ApiError> {
    let note = format!(
        "[This message is from the app, not typed by the person. The person lets the plan go on: it may now use up to {percent}% of a subscription's week. \
         Carry on where it stopped: hand out every step whose turn it is, and tell the person briefly what you started.]"
    );
    let notice = GO_ON_NOTICE.to_owned();
    engine
        .actor(thread_id)?
        .send(Cmd::HelperNews { note, notice })
        .await
        .map_err(|_| ApiError::internal("The agent could not be told. Send it a message."))
}

/// The person lets a plan that has stopped at its limit use as much again.
pub async fn go_on(engine: &Arc<Engine>, thread: &Thread, item_id: &str) -> Result<(), ApiError> {
    let percent = {
        let _held = engine.plan_lock.lock().await;
        let gone = || ApiError::conflict("That plan isn't waiting any more.");
        let mut item = engine.store.item(item_id).await?.ok_or_else(gone)?;
        let ItemKind::TeamPlan {
            limit: Some(l),
            state: PlanState::Started,
            ..
        } = &mut item.kind
        else {
            return Err(gone());
        };
        if !l.paused {
            return Err(gone());
        }
        l.percent = l.used.ceil() as u32 + l.each;
        l.paused = false;
        let percent = l.percent;
        keep(engine, item).await;
        percent
    };
    tell_go_on(engine, &thread.id, percent).await
}

/// The person changed a project's limits: a plan that waited may have room again, and one
/// without a limit shows none.
pub async fn setting_changed(engine: &Arc<Engine>, project_id: &str) {
    let threads = engine.store.threads(Some(project_id), false).await;
    for thread in threads.unwrap_or_default() {
        if !crate::team::may_lead(&thread) {
            continue;
        }
        let Some((mut item, _)) = under_way(engine, &thread.id).await else {
            continue;
        };
        let ItemKind::TeamPlan {
            limit: Some(was), ..
        } = &item.kind
        else {
            continue;
        };
        let waited = was.paused;
        let now = look(engine, &thread, false).await;
        if now.is_none() {
            let _held = engine.plan_lock.lock().await;
            if let ItemKind::TeamPlan { limit, .. } = &mut item.kind {
                *limit = None;
            }
            keep(engine, item).await;
        }
        if waited && now.as_ref().is_none_or(|l| !l.paused) {
            let percent = now.map_or(100, |l| l.percent);
            if let Err(e) = tell_go_on(engine, &thread.id, percent).await {
                tracing::debug!("a plan's leader was not told: {}", e.message);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(label: &str, at: f64, resets_at: i64) -> PlanMeter {
        PlanMeter {
            provider_id: "claude".into(),
            label: label.into(),
            at,
            resets_at: Some(resets_at),
            rose: 0.0,
        }
    }

    #[test]
    fn a_plan_is_charged_for_what_the_meters_rose_by_while_it_worked() {
        let week = 7 * 24 * 60 * 60 * 1000;
        let mut seen = Vec::new();
        advance(&mut seen, vec![m("week", 20.0, week)], true);
        assert_eq!(seen[0].rose, 0.0, "what was used before is not the plan's");
        advance(&mut seen, vec![m("week", 22.0, week + 5)], true);
        assert_eq!(seen[0].rose, 2.0);
        // The person worked on something else overnight.
        advance(&mut seen, vec![m("week", 40.0, week)], false);
        advance(&mut seen, vec![m("week", 41.0, week)], true);
        assert_eq!(seen[0].rose, 3.0);
        // The week turned over: the new meter starts from nothing.
        advance(&mut seen, vec![m("week", 1.5, 2 * week)], true);
        assert_eq!(seen[0].rose, 4.5);
        // A figure put right downwards takes nothing back.
        advance(&mut seen, vec![m("week", 1.0, 2 * week)], true);
        assert_eq!(seen[0].rose, 4.5);
        // One first heard of later starts from there.
        advance(&mut seen, vec![m("week (Fable)", 60.0, 2 * week)], true);
        assert_eq!(seen[1].rose, 0.0);
    }
}
