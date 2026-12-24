//! Questions the agent the person talks to puts to them without stopping (the `ask` tool),
//! and what a conversation has open for the person.
//!
//! A question written into an answer is easily missed: the conversation then looks as if it
//! had come to rest. One asked with this tool is an item of its own that stays open after
//! the turn, through restarts, until the person answers it, puts it aside, or its agent
//! takes it back. Helpers work on meanwhile. The answer reaches the agent as news, in a
//! turn of its own when it is free.
//!
//! What waits (such a question, a plan to start, versions to choose from) is also noted on
//! the thread itself (`Thread::waits_for`), which is how every list, count and notification
//! knows of it.

use std::sync::Arc;

use pp_protocol::api::threads::{ThreadItem, ThreadItemEvent, WaitsFor};
use pp_protocol::timeline::{
    Answer, Item, ItemKind, ItemStatus, PlanState, Question, QuestionOption, VariantState,
    VariantsState, ASKED,
};
use pp_protocol::ApiError;
use serde_json::Value;

use crate::actor::Cmd;
use crate::core::Engine;
use crate::util::{clip, new_id, now_ms};

/// What the timeline says a turn is for, when the person has answered.
const ANSWERED_NOTICE: &str = "You answered a question.";
const MOST_QUESTIONS: usize = 4;
const MOST_OPTIONS: usize = 6;

/// Note on the thread what it has open for the person, if that has changed.
pub async fn refresh(engine: &Engine, thread_id: &str) {
    let now = waits(engine, thread_id).await;
    match engine.store.thread(thread_id).await {
        Ok(Some(t)) if t.waits_for != now => {}
        _ => return,
    }
    if let Err(e) = engine
        .adjust_thread(thread_id, move |t| t.waits_for = now)
        .await
    {
        tracing::error!("what a thread waits for was not kept: {}", e.message);
    }
}

async fn waits(engine: &Engine, thread_id: &str) -> Option<WaitsFor> {
    let store = &engine.store;
    if !store.open_questions(thread_id).await.ok()?.is_empty() {
        return Some(WaitsFor::Question);
    }
    let last = |kind: &'static str| async move {
        store
            .last_of_kind(thread_id, kind)
            .await
            .ok()
            .flatten()
            .map(|i| i.kind)
    };
    if let Some(ItemKind::TeamPlan { state, limit, .. }) = last("team_plan").await {
        if state == PlanState::Proposed {
            return Some(WaitsFor::Plan);
        }
        if state == PlanState::Started && limit.is_some_and(|l| l.paused) {
            return Some(WaitsFor::PlanLimit);
        }
    }
    if let Some(ItemKind::Variants {
        options,
        state: VariantsState::Open,
        ..
    }) = last("variants").await
    {
        let any = |s: VariantState| options.iter().any(|o| o.state == s);
        if any(VariantState::Ready) && !any(VariantState::Working) {
            return Some(WaitsFor::Versions);
        }
    }
    None
}

fn words(v: &Value) -> Option<String> {
    v.as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// The questions an agent asked, read leniently: a choice is its words, or its words and
/// more about it.
fn questions_of(args: &Value) -> Result<Vec<Question>, String> {
    let given = args
        .get("questions")
        .and_then(Value::as_array)
        .filter(|q| !q.is_empty())
        .ok_or("Say what you ask: \"questions\" is missing.")?;
    if given.len() > MOST_QUESTIONS {
        return Err(format!(
            "Ask at most {MOST_QUESTIONS} questions at once: only what the person alone can decide."
        ));
    }
    given
        .iter()
        .enumerate()
        .map(|(i, q)| {
            let text = words(q)
                .or_else(|| words(&q["question"]))
                .or_else(|| words(&q["text"]))
                .ok_or_else(|| format!("Question {} has no words.", i + 1))?;
            let mut options: Vec<QuestionOption> = Vec::new();
            for o in q["options"].as_array().into_iter().flatten() {
                let Some(label) = words(o).or_else(|| words(&o["label"])) else {
                    continue;
                };
                // The answer names a choice by its words: two alike could not be told apart.
                if options.iter().all(|x| x.label != label) {
                    options.push(QuestionOption {
                        label: clip(&label, 120),
                        description: words(&o["description"]).map(|d| clip(&d, 300)),
                    });
                }
            }
            if options.len() > MOST_OPTIONS {
                return Err(format!(
                    "Question {} has more than {MOST_OPTIONS} choices.",
                    i + 1
                ));
            }
            Ok(Question {
                id: (i + 1).to_string(),
                text: clip(&text, 1000),
                header: None,
                options,
                multi_select: q["several"].as_bool().unwrap_or(false),
            })
        })
        .collect()
}

fn asked(item: &Item) -> String {
    match &item.kind {
        ItemKind::Question { questions, .. } => questions
            .iter()
            .map(|q| q.text.as_str())
            .collect::<Vec<_>>()
            .join(" / "),
        _ => String::new(),
    }
}

/// The tool: put questions to the person, or take one back.
pub async fn ask(engine: &Arc<Engine>, thread_id: &str, args: &Value) -> Result<String, String> {
    let open = engine
        .store
        .open_questions(thread_id)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(settled) = args.get("settled").and_then(words) {
        let wanted = settled.to_lowercase();
        let found: Vec<&Item> = open
            .iter()
            .filter(|i| asked(i).to_lowercase().contains(&wanted))
            .collect();
        let item = match (found.as_slice(), open.as_slice()) {
            ([one], _) => *one,
            (_, []) => return Ok("No question of yours is open any more.".into()),
            _ => {
                return Err(format!(
                    "Say which question is settled, in a few words exactly as they stand in it. Open now:\n{}",
                    open.iter()
                        .map(|i| format!("- {}", asked(i)))
                        .collect::<Vec<_>>()
                        .join("\n")
                ))
            }
        };
        close(engine, item.clone(), None).await?;
        if args.get("questions").is_none() {
            return Ok("Taken back: the person is no longer asked.".into());
        }
    }
    let questions = questions_of(args)?;
    let same = questions
        .iter()
        .map(|q| q.text.as_str())
        .collect::<Vec<_>>()
        .join(" / ");
    if open.iter().any(|i| asked(i) == same) {
        return Ok("The person is being asked that already, and it stays open until they answer. Do not ask it again.".into());
    }
    let tx = engine.actor(thread_id).map_err(|e| e.message)?;
    let (reply, shown) = tokio::sync::oneshot::channel();
    let lost = || "The question could not be shown.".to_owned();
    tx.send(Cmd::ShowItem {
        kind: Box::new(ItemKind::Question {
            request_id: format!("{ASKED}{}", new_id()),
            questions,
            answers: None,
        }),
        reply,
    })
    .await
    .map_err(|_| lost())?;
    shown.await.map_err(|_| lost())??;
    refresh(engine, thread_id).await;
    Ok("The person is asked, with buttons to answer, and it stays open until they do. Do not wait and do not repeat the question in your answer: go on with everything that does not hang on it, or end your turn. You are given the answer in a new message.".into())
}

/// End an open question. False when somebody else has just done so.
async fn close(engine: &Engine, item: Item, given: Option<Vec<Answer>>) -> Result<bool, String> {
    // One at a time: of two answers at the same moment only the first counts.
    let _held = engine.asks_lock.lock().await;
    let Some(mut item) = engine
        .store
        .item(&item.id)
        .await
        .map_err(|e| e.to_string())?
        .filter(|i| i.status == ItemStatus::InProgress)
    else {
        return Ok(false);
    };
    item.status = match given {
        Some(_) => ItemStatus::Completed,
        None => ItemStatus::Cancelled,
    };
    item.completed_at = Some(now_ms());
    if let ItemKind::Question { answers, .. } = &mut item.kind {
        *answers = given;
    }
    engine
        .store
        .update_item(&item)
        .await
        .map_err(|e| e.to_string())?;
    let thread_id = item.thread_id.clone();
    engine.events.emit::<ThreadItem>(&ThreadItemEvent {
        thread_id: thread_id.clone(),
        item,
    });
    refresh(engine, &thread_id).await;
    Ok(true)
}

/// The person's answer to such a question, or none when they put it aside.
pub async fn answer(
    engine: &Arc<Engine>,
    thread_id: &str,
    request_id: &str,
    answers: Vec<Answer>,
) -> Result<(), ApiError> {
    let over = || ApiError::conflict("That question isn't waiting for an answer any more.");
    let item = engine
        .store
        .open_questions(thread_id)
        .await?
        .into_iter()
        .find(|i| matches!(&i.kind, ItemKind::Question { request_id: r, .. } if r == request_id))
        .ok_or_else(over)?;
    let ItemKind::Question { questions, .. } = item.kind.clone() else {
        return Err(over());
    };
    let aside = answers.iter().all(|a| a.values.is_empty());
    let given = (!aside).then(|| answers.clone());
    if !close(engine, item, given)
        .await
        .map_err(ApiError::internal)?
    {
        return Err(over());
    }
    let tx = engine.actor(thread_id)?;
    let sent = if aside {
        // Not worth waking anybody for: it is told with what comes next.
        let list: Vec<&str> = questions.iter().map(|q| q.text.as_str()).collect();
        tx.send(Cmd::Tell {
            note: format!(
                "[This message is from the app. The person would rather not decide this: {} Take the choice that is easiest to change later, and do not bring it up again.]",
                list.join(" / ")
            ),
        })
        .await
    } else {
        let lines: Vec<String> = questions
            .iter()
            .map(|q| {
                let said = answers
                    .iter()
                    .find(|a| a.question_id == q.id)
                    .map(|a| a.values.join(", "))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "(not answered)".into());
                format!("- {}\n  Answer: {said}", q.text)
            })
            .collect();
        tx.send(Cmd::HelperNews {
            note: format!(
                "[This message is from the app: the person answered what you asked.\n{}\n\nAct on it now.]",
                lines.join("\n")
            ),
            notice: ANSWERED_NOTICE.to_owned(),
        })
        .await
    };
    sent.map_err(|_| {
        ApiError::internal("The agent could not be told. Send it a message with your answer.")
    })
}

/// What an agent is told with a message of the person's while a question of its own is open:
/// they may have answered it there.
pub async fn still_open(engine: &Engine, thread_id: &str) -> Option<String> {
    let open = engine.store.open_questions(thread_id).await.ok()?;
    if open.is_empty() {
        return None;
    }
    let list: Vec<String> = open.iter().map(|i| format!("\"{}\"", asked(i))).collect();
    Some(format!(
        "[From the app, not the person. You still have a question open with them: {}. If their message settles it, take it back with the ask tool (settled: a few of its words); otherwise leave it open and do not repeat it.]",
        list.join("; ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn questions_are_read_however_an_agent_writes_them() {
        let read = questions_of(&json!({"questions": [
            {"question": "Which database?", "options": ["SQLite", {"label": "Postgres", "description": "A server."}, "SQLite"]},
            "What is it called?"
        ]}))
        .unwrap();
        assert_eq!(read.len(), 2);
        assert_eq!(read[0].options.len(), 2);
        assert_eq!(read[0].options[1].description.as_deref(), Some("A server."));
        assert!(read[1].options.is_empty() && read[1].id == "2");
        assert!(questions_of(&json!({})).is_err());
        assert!(questions_of(&json!({"questions": [{"options": ["a"]}]})).is_err());
    }
}
