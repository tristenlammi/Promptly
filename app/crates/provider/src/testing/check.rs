//! Does a recorded stream of events obey the rules?

use std::collections::{HashMap, HashSet};

use pp_protocol::timeline::{DeltaField, ItemKind, ItemStatus};

use crate::{AgentEvent, AgentItem};

/// Check a stream of events against the rules in the crate docs, apart from how many turns
/// there should have been (use [`check_stream_turns`] when that is known).
///
/// * every started item is completed, by the time its turn completes and at the end;
/// * an item id is used for one item only, and its kind never changes;
/// * a delta goes to an item in progress and to a field that kind of item has (`Text` to
///   messages, reasoning and plans; `Output` to commands and tools);
/// * an update goes to an item in progress, a completion to an item started and not yet
///   completed, with a status that says it is over;
/// * request ids of approvals and questions are unique;
/// * a `parent_id` names a [`ItemKind::SubAgent`] item that was started;
/// * nothing comes after `Closed`.
///
/// Returns every problem found, each saying which event (counting from 0) it is about.
pub fn check_stream(events: &[AgentEvent]) -> Result<(), Vec<String>> {
    run(events, None)
}

/// [`check_stream`], and also: exactly `turns` of `TurnCompleted`. `turns` is how many
/// `start_turn` calls returned `Ok`.
pub fn check_stream_turns(events: &[AgentEvent], turns: usize) -> Result<(), Vec<String>> {
    run(events, Some(turns))
}

struct Seen {
    kind: &'static str,
    done: bool,
    parent: Option<String>,
}

fn run(events: &[AgentEvent], turns: Option<usize>) -> Result<(), Vec<String>> {
    let mut problems: Vec<String> = Vec::new();
    let mut items: HashMap<String, Seen> = HashMap::new();
    let mut requests: HashSet<String> = HashSet::new();
    let mut completed_turns = 0usize;
    let mut closed_at: Option<usize> = None;

    for (n, event) in events.iter().enumerate() {
        let mut bad = |msg: String| problems.push(format!("event {n}: {msg}"));

        if let Some(c) = closed_at {
            bad(format!("comes after Closed (event {c})"));
            continue;
        }

        match event {
            AgentEvent::SessionStarted { .. }
            | AgentEvent::TurnStarted
            | AgentEvent::Mark { .. }
            | AgentEvent::Usage(_)
            | AgentEvent::RateLimits(_) => {}

            AgentEvent::ItemStarted { item } => {
                if item.id.is_empty() {
                    bad("an item started with an empty id".into());
                } else if items.contains_key(&item.id) {
                    bad(format!("item id {:?} is used for a second item", item.id));
                }
                if item.status != ItemStatus::InProgress {
                    bad(format!(
                        "item {:?} started with status {:?}, not InProgress",
                        item.id, item.status
                    ));
                }
                if let Err(m) = check_parent(&items, item.parent_id.as_deref()) {
                    bad(format!("item {:?}: {m}", item.id));
                }
                items.entry(item.id.clone()).or_insert(Seen {
                    kind: kind_name(&item.kind),
                    done: false,
                    parent: item.parent_id.clone(),
                });
            }

            AgentEvent::ItemDelta { item_id, field, .. } => match items.get(item_id) {
                None => bad(format!(
                    "delta for item {item_id:?}, which was never started"
                )),
                Some(s) if s.done => bad(format!(
                    "delta for item {item_id:?}, which is already completed"
                )),
                Some(s) => {
                    if !field_fits(*field, s.kind) {
                        bad(format!(
                            "delta to {field:?} of item {item_id:?}, but a {} has no such field",
                            s.kind
                        ));
                    }
                }
            },

            AgentEvent::ItemUpdated { item } => match items.get(&item.id) {
                None => bad(format!(
                    "update of item {:?}, which was never started",
                    item.id
                )),
                Some(s) if s.done => bad(format!(
                    "update of item {:?}, which is already completed",
                    item.id
                )),
                Some(s) => {
                    check_same(s, item, &mut bad);
                    if item.status != ItemStatus::InProgress {
                        bad(format!(
                            "update of item {:?} with status {:?}; an update is for an item still in progress",
                            item.id, item.status
                        ));
                    }
                }
            },

            AgentEvent::ItemCompleted { item } => match items.get_mut(&item.id) {
                None => bad(format!(
                    "completion of item {:?}, which was never started",
                    item.id
                )),
                Some(s) if s.done => bad(format!("item {:?} is completed twice", item.id)),
                Some(s) => {
                    check_same(s, item, &mut bad);
                    if item.status == ItemStatus::InProgress {
                        bad(format!(
                            "item {:?} completed but its status is still InProgress",
                            item.id
                        ));
                    }
                    s.done = true;
                }
            },

            AgentEvent::ApprovalRequested {
                request_id,
                parent_id,
                ..
            }
            | AgentEvent::QuestionAsked {
                request_id,
                parent_id,
                ..
            } => {
                if request_id.is_empty() {
                    bad("a request has an empty id".into());
                } else if !requests.insert(request_id.clone()) {
                    bad(format!("request id {request_id:?} is used twice"));
                }
                if let Err(m) = check_parent(&items, parent_id.as_deref()) {
                    bad(format!("request {request_id:?}: {m}"));
                }
            }

            AgentEvent::RequestWithdrawn { request_id } => {
                if !requests.contains(request_id) {
                    bad(format!(
                        "request {request_id:?} is withdrawn but was never made"
                    ));
                }
            }

            AgentEvent::TurnCompleted { .. } => {
                completed_turns += 1;
                let open = open_items(&items);
                if !open.is_empty() {
                    bad(format!(
                        "the turn completed while items were still in progress: {}",
                        open.join(", ")
                    ));
                }
            }

            AgentEvent::Closed { .. } => {
                closed_at = Some(n);
                let open = open_items(&items);
                if !open.is_empty() {
                    bad(format!(
                        "closed while items were still in progress: {}",
                        open.join(", ")
                    ));
                }
            }
        }
    }

    let open = open_items(&items);
    if !open.is_empty() && closed_at.is_none() {
        problems.push(format!(
            "the stream ended with items still in progress: {}",
            open.join(", ")
        ));
    }
    if let Some(expected) = turns {
        if completed_turns != expected {
            problems.push(format!(
                "{expected} turn(s) were started but the stream has {completed_turns} TurnCompleted"
            ));
        }
    }

    if problems.is_empty() {
        Ok(())
    } else {
        Err(problems)
    }
}

fn open_items(items: &HashMap<String, Seen>) -> Vec<String> {
    let mut open: Vec<String> = items
        .iter()
        .filter(|(_, s)| !s.done)
        .map(|(id, _)| format!("{id:?}"))
        .collect();
    open.sort();
    open
}

fn check_parent(items: &HashMap<String, Seen>, parent: Option<&str>) -> Result<(), String> {
    match parent {
        None => Ok(()),
        Some(p) => match items.get(p) {
            None => Err(format!("its parent {p:?} was never started")),
            Some(s) if s.kind != "SubAgent" => {
                Err(format!("its parent {p:?} is a {}, not a SubAgent", s.kind))
            }
            Some(_) => Ok(()),
        },
    }
}

fn check_same(seen: &Seen, item: &AgentItem, bad: &mut impl FnMut(String)) {
    let now = kind_name(&item.kind);
    if now != seen.kind {
        bad(format!(
            "item {:?} started as a {} and is now a {now}",
            item.id, seen.kind
        ));
    }
    if item.parent_id != seen.parent {
        bad(format!("item {:?} changed its parent_id", item.id));
    }
}

fn field_fits(field: DeltaField, kind: &str) -> bool {
    match field {
        DeltaField::Text => matches!(kind, "AssistantMessage" | "Reasoning" | "Plan"),
        DeltaField::Output => matches!(kind, "Command" | "Tool"),
    }
}

fn kind_name(kind: &ItemKind) -> &'static str {
    match kind {
        ItemKind::UserMessage { .. } => "UserMessage",
        ItemKind::AssistantMessage { .. } => "AssistantMessage",
        ItemKind::Reasoning { .. } => "Reasoning",
        ItemKind::Command { .. } => "Command",
        ItemKind::FileChange { .. } => "FileChange",
        ItemKind::FileRead { .. } => "FileRead",
        ItemKind::Search { .. } => "Search",
        ItemKind::Web { .. } => "Web",
        ItemKind::Tool { .. } => "Tool",
        ItemKind::Todos { .. } => "Todos",
        ItemKind::Plan { .. } => "Plan",
        ItemKind::TeamPlan { .. } => "TeamPlan",
        ItemKind::Variants { .. } => "Variants",
        ItemKind::JobDone { .. } => "JobDone",
        ItemKind::SubAgent { .. } => "SubAgent",
        ItemKind::Approval { .. } => "Approval",
        ItemKind::Question { .. } => "Question",
        ItemKind::Error { .. } => "Error",
        ItemKind::Notice { .. } => "Notice",
        ItemKind::Goal { .. } => "Goal",
    }
}

#[cfg(test)]
mod tests {
    use pp_protocol::timeline::{ApprovalRequest, Question, TodoStatus};

    use super::*;
    use crate::testing::*;
    use crate::TurnOutcome;

    fn good_turn() -> Vec<AgentEvent> {
        vec![
            AgentEvent::SessionStarted {
                resume: None,
                model: None,
            },
            started(assistant_message_started("a")),
            text_delta("a", "hello "),
            text_delta("a", "world"),
            completed(assistant_message("a", "hello world")),
            started(command_started("c", "ls")),
            output_delta("c", "x\n"),
            completed(command_done("c", "ls", "x\n", 0)),
            turn_completed(),
        ]
    }

    fn problems(events: &[AgentEvent]) -> Vec<String> {
        check_stream(events).expect_err("the stream should have been rejected")
    }

    fn mentions(problems: &[String], what: &str) -> bool {
        problems.iter().any(|p| p.contains(what))
    }

    #[test]
    fn a_good_stream_passes() {
        assert_eq!(check_stream(&good_turn()), Ok(()));
        assert_eq!(check_stream_turns(&good_turn(), 1), Ok(()));
    }

    #[test]
    fn an_empty_stream_passes_with_no_turns() {
        assert_eq!(check_stream_turns(&[], 0), Ok(()));
    }

    #[test]
    fn an_item_that_never_completes_is_found() {
        let mut ev = good_turn();
        ev.remove(4);
        let p = problems(&ev);
        assert!(mentions(&p, "still in progress"), "{p:?}");
    }

    #[test]
    fn a_reused_id_is_found() {
        let mut ev = good_turn();
        ev.insert(5, started(assistant_message_started("a")));
        assert!(mentions(&problems(&ev), "second item"));
    }

    #[test]
    fn a_delta_for_an_unknown_or_finished_item_is_found() {
        let mut ev = good_turn();
        ev.insert(1, text_delta("ghost", "x"));
        assert!(mentions(&problems(&ev), "never started"));

        let mut ev = good_turn();
        ev.insert(5, text_delta("a", "late"));
        assert!(mentions(&problems(&ev), "already completed"));
    }

    #[test]
    fn a_delta_to_a_field_the_kind_lacks_is_found() {
        let mut ev = good_turn();
        ev.insert(2, output_delta("a", "x"));
        assert!(mentions(&problems(&ev), "no such field"));

        let mut ev = good_turn();
        ev.insert(6, text_delta("c", "x"));
        assert!(mentions(&problems(&ev), "no such field"));
    }

    #[test]
    fn a_completion_that_changes_the_kind_is_found() {
        let mut ev = good_turn();
        ev[4] = completed(reasoning("a", "hello world"));
        assert!(mentions(&problems(&ev), "now a Reasoning"));
    }

    #[test]
    fn completing_twice_or_without_starting_is_found() {
        let mut ev = good_turn();
        ev.insert(5, completed(assistant_message("a", "x")));
        assert!(mentions(&problems(&ev), "completed twice"));

        let mut ev = good_turn();
        ev.insert(1, completed(assistant_message("zzz", "x")));
        assert!(mentions(&problems(&ev), "never started"));
    }

    #[test]
    fn a_completion_that_is_still_in_progress_is_found() {
        let mut ev = good_turn();
        ev[4] = completed(with_status(
            assistant_message("a", "x"),
            ItemStatus::InProgress,
        ));
        assert!(mentions(&problems(&ev), "still InProgress"));
    }

    #[test]
    fn an_item_that_starts_complete_is_found() {
        let mut ev = good_turn();
        ev[1] = started(assistant_message("a", "x"));
        assert!(mentions(&problems(&ev), "not InProgress"));
    }

    #[test]
    fn updates_must_target_items_in_progress() {
        let mut ev = vec![
            started(todos(
                "t",
                ItemStatus::InProgress,
                &[("one", TodoStatus::Pending)],
            )),
            AgentEvent::ItemUpdated {
                item: todos(
                    "t",
                    ItemStatus::InProgress,
                    &[("one", TodoStatus::InProgress)],
                ),
            },
            completed(todos(
                "t",
                ItemStatus::Completed,
                &[("one", TodoStatus::Done)],
            )),
        ];
        assert_eq!(check_stream(&ev), Ok(()));
        ev.push(AgentEvent::ItemUpdated {
            item: todos("t", ItemStatus::InProgress, &[]),
        });
        assert!(mentions(&problems(&ev), "already completed"));
    }

    #[test]
    fn the_number_of_turn_completions_must_match() {
        assert!(mentions(
            &check_stream_turns(&good_turn(), 2).unwrap_err(),
            "2 turn(s)"
        ));
        let mut two = good_turn();
        two.push(turn_completed());
        assert!(mentions(
            &check_stream_turns(&two, 1).unwrap_err(),
            "2 TurnCompleted"
        ));
    }

    #[test]
    fn nothing_may_come_after_closed() {
        let mut ev = good_turn();
        ev.push(AgentEvent::Closed { error: None });
        assert_eq!(check_stream_turns(&ev, 1), Ok(()));
        ev.push(AgentEvent::Usage(Default::default()));
        assert!(mentions(&problems(&ev), "after Closed"));
    }

    #[test]
    fn a_turn_cannot_complete_with_items_open() {
        let ev = vec![
            started(command_started("c", "ls")),
            AgentEvent::TurnCompleted {
                outcome: TurnOutcome::Interrupted,
            },
        ];
        assert!(mentions(&problems(&ev), "turn completed while"));
    }

    #[test]
    fn request_ids_must_be_unique() {
        let approval = |id: &str| AgentEvent::ApprovalRequested {
            request_id: id.into(),
            parent_id: None,
            request: ApprovalRequest::Command {
                command: "ls".into(),
                cwd: None,
                reason: None,
            },
        };
        let question = |id: &str| AgentEvent::QuestionAsked {
            request_id: id.into(),
            parent_id: None,
            questions: vec![Question {
                id: "q".into(),
                text: "?".into(),
                header: None,
                options: vec![],
                multi_select: false,
            }],
        };
        assert_eq!(
            check_stream(&[approval("r1"), question("r2"), approval("r3")]),
            Ok(())
        );
        let p = problems(&[approval("r1"), question("r1")]);
        assert!(mentions(&p, "used twice"), "{p:?}");
    }

    #[test]
    fn parents_must_be_started_sub_agents() {
        let child = with_parent(command_started("c", "ls"), "sub");
        let ok = vec![
            started(sub_agent_started("sub", "helper", "do it")),
            started(child.clone()),
            completed(with_status(child.clone(), ItemStatus::Completed)),
            completed(with_status(
                sub_agent_started("sub", "helper", "do it"),
                ItemStatus::Completed,
            )),
        ];
        assert_eq!(check_stream(&ok), Ok(()));

        assert!(mentions(
            &problems(&[
                started(child.clone()),
                completed(with_status(child.clone(), ItemStatus::Cancelled))
            ]),
            "never started"
        ));

        let not_sub = vec![
            started(command_started("sub", "ls")),
            started(child.clone()),
            completed(with_status(child, ItemStatus::Cancelled)),
            completed(with_status(
                command_started("sub", "ls"),
                ItemStatus::Cancelled,
            )),
        ];
        assert!(mentions(&problems(&not_sub), "not a SubAgent"));
    }

    #[test]
    fn a_request_may_name_a_parent_too() {
        let ev = vec![AgentEvent::ApprovalRequested {
            request_id: "r".into(),
            parent_id: Some("nope".into()),
            request: ApprovalRequest::Plan {
                markdown: "x".into(),
            },
        }];
        assert!(mentions(&problems(&ev), "never started"));
    }
}
