//! `team.hand`: the person hands a task straight to one of the team's helpers.

use std::sync::Arc;

use pp_protocol::api::providers::{
    KnownLimits, ProviderTurns, ProvidersListResult, ProvidersUpdate, ProvidersUpdateParams,
    ProvidersUsage, ProvidersUsageResult,
};
use pp_protocol::api::team::{
    PlanAnswer, TeamGrant, TeamGrants, TeamGrantsParams, TeamGrantsResult, TeamHand,
    TeamHandParams, TeamPlanAnswer, TeamPlanAnswerParams, TeamRevoke, TeamRevokeParams,
    TeamVariantAnswer, TeamVariantAnswerParams, TeamVariantPicture, TeamVariantPictureParams,
    TeamVariantPictureResult, MAX_TASK_CHARS,
};
use pp_protocol::api::threads::{ThreadItem, ThreadItemEvent};
use pp_protocol::api::turns::TurnsStartResult;
use pp_protocol::timeline::InputPart;
use pp_protocol::timeline::{ItemKind, PlanState};
use pp_protocol::ApiError;
use pp_protocol::Empty;
use pp_rpc::Router;

use super::serve;
use crate::actor::Cmd;
use crate::core::{ask, Engine};
use crate::util::{new_id, now_ms};

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, TeamHand, hand);
    serve!(router, engine, TeamPlanAnswer, plan_answer);
    serve!(router, engine, TeamVariantAnswer, variant_answer);
    serve!(router, engine, TeamVariantPicture, variant_picture);
    serve!(router, engine, ProvidersUsage, usage);
    serve!(router, engine, ProvidersUpdate, update);
    serve!(router, engine, TeamGrants, grants);
    serve!(router, engine, TeamRevoke, revoke);
}

/// Bring an agent up to date. Not while it works: its program is replaced. Its idle sessions
/// are closed, so that no chat goes on with the old program.
async fn update(
    engine: &Arc<Engine>,
    p: ProvidersUpdateParams,
) -> Result<ProvidersListResult, ApiError> {
    let name = engine
        .providers
        .info(&p.provider_id)
        .map_or_else(|| p.provider_id.clone(), |i| i.name);
    let working = close_idle(engine, &p.provider_id).await;
    if working > 0 {
        let chats = if working == 1 {
            "a chat"
        } else {
            "several chats"
        };
        return Err(ApiError::conflict(format!(
            "{name} is working in {chats}. Update it when that is done."
        )));
    }
    let updated = engine.providers.update(&p.provider_id).await;
    close_idle(engine, &p.provider_id).await;
    updated
        .map(|providers| ProvidersListResult { providers })
        .map_err(ApiError::conflict)
}

/// Close the idle sessions of an agent; how many of its sessions are working.
async fn close_idle(engine: &Arc<Engine>, provider_id: &str) -> usize {
    let mut working = 0;
    for (thread_id, busy) in engine.sessions.open() {
        let its = engine
            .thread(&thread_id)
            .await
            .is_ok_and(|t| t.provider_id == provider_id);
        match (its, busy) {
            (true, true) => working += 1,
            (true, false) => engine.sessions.close_idle(&thread_id),
            _ => {}
        }
    }
    working
}

async fn hand(engine: &Arc<Engine>, p: TeamHandParams) -> Result<TurnsStartResult, ApiError> {
    let thread = engine.thread(&p.thread_id).await?;
    if !crate::team::may_lead(&thread) {
        return Err(ApiError::invalid(
            "A helper's own run, or a side chat, has no team to hand work to.",
        ));
    }
    let task = p.task.trim().to_owned();
    if task.is_empty() {
        return Err(ApiError::invalid("Say what the helper should do."));
    }
    if task.chars().count() > MAX_TASK_CHARS {
        return Err(ApiError::invalid("That task is too long."));
    }
    let team = crate::team::team_for(engine, &thread).await;
    let Some(helper) = team.iter().find(|h| h.name == p.helper) else {
        return Err(ApiError::invalid(format!(
            "There is no helper called \"{}\" in this thread's team.",
            p.helper
        )));
    };
    let tx = engine.actor(&thread.id)?;
    let (helper, shown) = (helper.name.clone(), format!("@{} {task}", helper.name));
    let answer = ask(&tx, move |reply| Cmd::Direct {
        turn_id: new_id(),
        helper,
        task,
        input: vec![InputPart::Text { text: shown }],
        reply,
    })
    .await??;
    Ok(TurnsStartResult {
        turn_id: answer.turn_id,
        queued: answer.queued,
        steered: Some(false),
    })
}

/// The thread a team belongs to: the one the person talks in.
async fn root_of(engine: &Arc<Engine>, thread_id: &str) -> Result<String, ApiError> {
    let thread = engine.thread(thread_id).await?;
    Ok(thread.helper.map(|h| h.of).unwrap_or(thread.id))
}

fn listed(keys: Vec<String>) -> TeamGrantsResult {
    TeamGrantsResult {
        grants: keys
            .into_iter()
            .map(|key| TeamGrant {
                words: crate::grants::words(&key),
                key,
            })
            .collect(),
    }
}

async fn grants(engine: &Arc<Engine>, p: TeamGrantsParams) -> Result<TeamGrantsResult, ApiError> {
    let root = root_of(engine, &p.thread_id).await?;
    Ok(listed(engine.store.grants(&root).await?))
}

async fn revoke(engine: &Arc<Engine>, p: TeamRevokeParams) -> Result<TeamGrantsResult, ApiError> {
    let root = root_of(engine, &p.thread_id).await?;
    let left: Vec<String> = match &p.key {
        Some(key) => engine
            .store
            .grants(&root)
            .await?
            .into_iter()
            .filter(|g| g != key)
            .collect(),
        None => Vec::new(),
    };
    engine.store.set_grants(&root, &left).await?;
    Ok(listed(left))
}

/// The person's answer to a plan: kept on the plan's item, and told to the agent, which is
/// given a turn for it as soon as it is free.
async fn plan_answer(engine: &Arc<Engine>, p: TeamPlanAnswerParams) -> Result<Empty, ApiError> {
    let gone = || ApiError::not_found("That plan isn't there any more.");
    let thread = engine.thread(&p.thread_id).await?;
    let mut item = engine
        .store
        .item(&p.item_id)
        .await?
        .filter(|i| i.thread_id == thread.id)
        .ok_or_else(gone)?;
    if matches!(p.answer, PlanAnswer::GoOn) {
        crate::plan_limit::go_on(engine, &thread, &item.id).await?;
        return Ok(Empty {});
    }
    let starts = matches!(p.answer, PlanAnswer::Start { .. });
    let ItemKind::TeamPlan { steps, state, .. } = &mut item.kind else {
        return Err(gone());
    };
    if *state != PlanState::Proposed {
        return Err(ApiError::conflict("That plan has been answered already."));
    }
    let note = match p.answer {
        PlanAnswer::Start { steps: wanted } => {
            if let Some(fault) = crate::team::plan_fault(engine, &thread, &wanted).await {
                return Err(ApiError::invalid(fault));
            }
            let changed = *steps != wanted;
            *steps = wanted;
            *state = PlanState::Started;
            format!(
                "[This message is from the app, not typed by the person. The person looked at your plan and said to start it{}. The plan now:\n{}\n\n\
                 Every helper named in it is on the team as it is now, whatever your tools' descriptions say: the person may have changed the team since you last looked. \
                 Carry it out as it reads here: hand out every step that waits for no other now, and each later step as soon as the steps it waits for are finished and merged. Tell the person briefly what you started.]",
                if changed { ", after changing it" } else { "" },
                crate::team::plan_words(steps)
            )
        }
        PlanAnswer::Changes { text } => {
            let text = text.trim().to_owned();
            if text.is_empty() {
                return Err(ApiError::invalid("Say what should be different."));
            }
            *state = PlanState::ChangesAsked { text: text.clone() };
            format!(
                "[This message is from the app. The person looked at your plan and wants it changed before anything starts. In their words:\n{text}\n\n\
                 Make a new plan with that in mind and show it with the plan tool. Hand out nothing yet.]"
            )
        }
        PlanAnswer::GoOn => return Err(gone()),
        PlanAnswer::Drop => {
            *state = PlanState::Dropped;
            "[This message is from the app. The person dropped your plan: none of it is to be done. Hand out nothing of it. Say in a sentence that it is dropped and ask what they want instead.]".to_owned()
        }
    };
    engine.store.update_item(&item).await?;
    engine.events.emit::<ThreadItem>(&ThreadItemEvent {
        thread_id: thread.id.clone(),
        item,
    });
    if starts {
        crate::plan_limit::look(engine, &thread, false).await;
    }
    crate::asks::refresh(engine, &thread.id).await;
    let tx = engine.actor(&thread.id)?;
    let notice = crate::team::PLAN_NOTICE.to_owned();
    if tx.send(Cmd::HelperNews { note, notice }).await.is_err() {
        return Err(ApiError::internal(
            "The agent could not be told. Send it a message saying what you chose.",
        ));
    }
    Ok(Empty {})
}

/// How much of each subscription is used, as far as the app knows.
async fn usage(engine: &Arc<Engine>, _: Empty) -> Result<ProvidersUsageResult, ApiError> {
    // Somebody looks: what has changed since follows as an event.
    crate::limits::ask_all(engine, crate::limits::LOOKED_AT);
    let mut limits: Vec<KnownLimits> = engine
        .limits
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .values()
        .map(|(limits, seen_at)| KnownLimits {
            limits: limits.clone(),
            seen_at: *seen_at,
        })
        .collect();
    limits.sort_by(|a, b| a.limits.provider_id.cmp(&b.limits.provider_id));
    let day = 24 * 60 * 60 * 1000;
    let turns_last_day = engine
        .store
        .turns_by_provider(now_ms() - day)
        .await?
        .into_iter()
        .map(|(provider_id, turns)| ProviderTurns { provider_id, turns })
        .collect();
    Ok(ProvidersUsageResult {
        limits,
        turns_last_day,
    })
}

async fn variant_answer(
    engine: &Arc<Engine>,
    p: TeamVariantAnswerParams,
) -> Result<Empty, ApiError> {
    crate::variants::answer(engine, &p.thread_id, &p.item_id, p.answer)
        .await
        .map_err(ApiError::invalid)?;
    Ok(Empty {})
}

async fn variant_picture(
    engine: &Arc<Engine>,
    p: TeamVariantPictureParams,
) -> Result<TeamVariantPictureResult, ApiError> {
    let data = crate::variants::picture(engine, &p.thread_id, &p.picture_id)
        .await
        .ok_or_else(|| ApiError::not_found("That picture isn't there any more."))?;
    Ok(TeamVariantPictureResult {
        mime: "image/jpeg".to_owned(),
        data,
    })
}
