//! Reading events from a session's sink in a test, with a time limit.

use std::time::Duration;

use pp_protocol::timeline::{DeltaField, ItemKind};
use tokio::sync::mpsc::UnboundedReceiver;

use crate::{AgentEvent, AgentItem, TurnOutcome};

/// Read events until one for which `stop` returns `true` (that event is included), the
/// session closes (`Closed` is included), or `timeout` passes since the call. A timeout is an
/// `Err` that carries the events seen so far in its text, so the failure says what happened.
pub async fn collect_until(
    rx: &mut UnboundedReceiver<AgentEvent>,
    timeout: Duration,
    mut stop: impl FnMut(&AgentEvent) -> bool,
) -> Result<Vec<AgentEvent>, String> {
    let mut seen = Vec::new();
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        match tokio::time::timeout_at(deadline, rx.recv()).await {
            Err(_) => {
                return Err(format!(
                    "waited {timeout:?} for the stream to get where it should; \
                     {} event(s) arrived: {:#?}",
                    seen.len(),
                    seen
                ))
            }
            Ok(None) => return Ok(seen),
            Ok(Some(event)) => {
                let done = stop(&event) || matches!(event, AgentEvent::Closed { .. });
                seen.push(event);
                if done {
                    return Ok(seen);
                }
            }
        }
    }
}

/// Read events up to and including the next `TurnCompleted` (or `Closed`).
pub async fn collect_turn(
    rx: &mut UnboundedReceiver<AgentEvent>,
    timeout: Duration,
) -> Result<Vec<AgentEvent>, String> {
    collect_until(rx, timeout, |e| {
        matches!(e, AgentEvent::TurnCompleted { .. })
    })
    .await
}

/// Everything that is waiting on the sink right now, without waiting for more.
pub fn collect_all(rx: &mut UnboundedReceiver<AgentEvent>) -> Vec<AgentEvent> {
    let mut out = Vec::new();
    while let Ok(e) = rx.try_recv() {
        out.push(e);
    }
    out
}

/// The outcome of every `TurnCompleted` in the stream, in order.
pub fn outcomes(events: &[AgentEvent]) -> Vec<TurnOutcome> {
    events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::TurnCompleted { outcome } => Some(outcome.clone()),
            _ => None,
        })
        .collect()
}

/// Every item of the stream in its final form: the last event that carried each item wins,
/// in the order the items started. Deltas are not applied; the completed item is whole.
pub fn items_of(events: &[AgentEvent]) -> Vec<AgentItem> {
    let mut order: Vec<String> = Vec::new();
    let mut last: std::collections::HashMap<String, AgentItem> = std::collections::HashMap::new();
    for e in events {
        match e {
            AgentEvent::ItemStarted { item }
            | AgentEvent::ItemUpdated { item }
            | AgentEvent::ItemCompleted { item } => {
                if !last.contains_key(&item.id) {
                    order.push(item.id.clone());
                }
                last.insert(item.id.clone(), item.clone());
            }
            _ => {}
        }
    }
    order
        .into_iter()
        .filter_map(|id| last.remove(&id))
        .collect()
}

/// All the assistant's words in the stream, put together from the deltas of
/// `AssistantMessage` items.
pub fn text_of(events: &[AgentEvent]) -> String {
    let mut message_ids = std::collections::HashSet::new();
    let mut out = String::new();
    for e in events {
        match e {
            AgentEvent::ItemStarted { item } => {
                if matches!(item.kind, ItemKind::AssistantMessage { .. }) {
                    message_ids.insert(item.id.clone());
                }
            }
            AgentEvent::ItemDelta {
                item_id,
                field: DeltaField::Text,
                text,
            } if message_ids.contains(item_id) => out.push_str(text),
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use tokio::sync::mpsc;

    use super::*;
    use crate::testing::*;

    #[tokio::test]
    async fn collects_up_to_the_turn_end_and_no_further() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        tx.send(started(assistant_message_started("a"))).unwrap();
        tx.send(text_delta("a", "hi ")).unwrap();
        tx.send(text_delta("a", "there")).unwrap();
        tx.send(completed(assistant_message("a", "hi there")))
            .unwrap();
        tx.send(turn_completed()).unwrap();
        tx.send(AgentEvent::Closed { error: None }).unwrap();
        let got = collect_turn(&mut rx, Duration::from_secs(1)).await.unwrap();
        assert_eq!(got.len(), 5);
        assert_eq!(text_of(&got), "hi there");
        assert_eq!(outcomes(&got), vec![TurnOutcome::Completed]);
        assert_eq!(items_of(&got).len(), 1);
        assert_eq!(collect_all(&mut rx).len(), 1);
    }

    #[tokio::test]
    async fn a_stream_that_stalls_is_an_error_not_a_hang() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        tx.send(started(assistant_message_started("a"))).unwrap();
        let err = collect_turn(&mut rx, Duration::from_millis(50))
            .await
            .unwrap_err();
        assert!(err.contains("1 event(s)"), "{err}");
        drop(tx);
    }

    #[tokio::test]
    async fn a_closed_channel_ends_the_collection() {
        let (tx, mut rx) = mpsc::unbounded_channel::<AgentEvent>();
        drop(tx);
        assert!(collect_turn(&mut rx, Duration::from_secs(1))
            .await
            .unwrap()
            .is_empty());
    }
}
