//! A running turn as the engine holds it in memory: the provider's item ids mapped to the
//! engine's items, streaming text not yet written, and the approvals and questions still
//! open.

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use pp_protocol::timeline::{ApprovalDecision, DeltaField, Item, ItemKind, ItemStatus, Turn};
use pp_provider::AgentItem;
use tokio::sync::oneshot;

use crate::util::{new_id, now_ms};

/// An item of the running turn that has not finished.
pub struct Open {
    pub item: Item,
    /// Text arrived that the database does not have yet.
    pub dirty: bool,
    pub saved_at: Instant,
}

pub struct TurnState {
    pub turn: Turn,
    /// The folder the turn works in, for the saved point after it.
    pub workspace: PathBuf,
    /// By the provider's item id.
    pub open: HashMap<String, Open>,
    /// Provider item id to engine item id, for every item of this turn: how `parent_id` is
    /// mapped. Bounded by the turn.
    pub ids: HashMap<String, String>,
    /// Approvals and questions waiting for the person, by request id.
    pub requests: HashMap<String, Item>,
    /// Of those, the ones the app itself asks before it does something for the agent, and
    /// who waits for the answer. The agent knows nothing of them.
    pub own_requests: HashMap<String, oneshot::Sender<ApprovalDecision>>,
    /// Set when the person asked to stop: past it the engine ends the turn itself.
    pub interrupt_deadline: Option<Instant>,
    /// When the provider last sent anything for this turn (or the person last answered it):
    /// what the silent-turn watchdog measures from.
    pub last_event: Instant,
    /// The project's setup command running in a new worktree, not an agent's turn: it has no
    /// session and no saved points.
    pub setup: bool,
    /// A task the person handed straight to a helper: the thread's own agent takes no part,
    /// so there is no session to hear from, but the helper may change files.
    pub direct: bool,
}

impl TurnState {
    pub fn new(turn: Turn, workspace: PathBuf) -> Self {
        Self {
            turn,
            workspace,
            open: HashMap::new(),
            ids: HashMap::new(),
            requests: HashMap::new(),
            own_requests: HashMap::new(),
            interrupt_deadline: None,
            last_event: Instant::now(),
            setup: false,
            direct: false,
        }
    }

    /// Is this a turn the thread's own agent takes no part in?
    pub fn sessionless(&self) -> bool {
        self.setup || self.direct
    }

    pub fn parent(&self, agent_parent: Option<&str>) -> Option<String> {
        agent_parent.and_then(|p| self.ids.get(p).cloned())
    }

    /// A new engine item for a provider's item (not stored yet: `seq` is 0 until it is).
    pub fn new_item(&mut self, agent: &AgentItem) -> Item {
        let id = new_id();
        self.ids.insert(agent.id.clone(), id.clone());
        let now = now_ms();
        Item {
            id,
            thread_id: self.turn.thread_id.clone(),
            turn_id: self.turn.id.clone(),
            seq: 0,
            status: agent.status,
            created_at: now,
            completed_at: finished(agent.status).then_some(now),
            parent_id: self.parent(agent.parent_id.as_deref()),
            kind: agent.kind.clone(),
        }
    }

    /// An engine item the engine makes itself (the person's message, an approval, a notice).
    pub fn own_item(&self, status: ItemStatus, parent_id: Option<String>, kind: ItemKind) -> Item {
        let now = now_ms();
        Item {
            id: new_id(),
            thread_id: self.turn.thread_id.clone(),
            turn_id: self.turn.id.clone(),
            seq: 0,
            status,
            created_at: now,
            completed_at: finished(status).then_some(now),
            parent_id,
            kind,
        }
    }

    /// Open items whose text has waited longer than `every` to be written.
    pub fn due(&self, every: Duration) -> Vec<String> {
        self.open
            .iter()
            .filter(|(_, o)| o.dirty && o.saved_at.elapsed() >= every)
            .map(|(id, _)| id.clone())
            .collect()
    }
}

pub fn finished(status: ItemStatus) -> bool {
    status != ItemStatus::InProgress
}

/// Append streamed text to the field it belongs to. False when the item has no such field.
pub fn append_delta(kind: &mut ItemKind, field: DeltaField, text: &str) -> bool {
    match (kind, field) {
        (ItemKind::AssistantMessage { text: t }, DeltaField::Text)
        | (ItemKind::Reasoning { text: t }, DeltaField::Text)
        | (ItemKind::Plan { markdown: t }, DeltaField::Text)
        | (ItemKind::Command { output: t, .. }, DeltaField::Output) => {
            t.push_str(text);
            true
        }
        (ItemKind::Tool { output, .. }, DeltaField::Output) => {
            output.get_or_insert_with(String::new).push_str(text);
            true
        }
        _ => false,
    }
}

/// The words of an agent's message, for the thread's preview.
pub fn spoken(kind: &ItemKind) -> Option<&str> {
    match kind {
        ItemKind::AssistantMessage { text } => Some(text),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pp_protocol::timeline::TurnStatus;

    #[test]
    fn deltas_land_in_their_field() {
        let mut k = ItemKind::AssistantMessage { text: "a".into() };
        assert!(append_delta(&mut k, DeltaField::Text, "b"));
        assert_eq!(k, ItemKind::AssistantMessage { text: "ab".into() });
        assert!(!append_delta(&mut k, DeltaField::Output, "x"));

        let mut t = ItemKind::Tool {
            name: "t".into(),
            server: None,
            title: None,
            input: serde_json::Value::Null,
            output: None,
        };
        assert!(append_delta(&mut t, DeltaField::Output, "out"));
        assert!(matches!(t, ItemKind::Tool { output: Some(ref o), .. } if o == "out"));

        let mut n = ItemKind::Notice { text: "n".into() };
        assert!(!append_delta(&mut n, DeltaField::Text, "x"));
    }

    #[test]
    fn parents_are_mapped_within_the_turn() {
        let turn = Turn {
            id: "u".into(),
            thread_id: "t".into(),
            status: TurnStatus::Running,
            started_at: 0,
            completed_at: None,
            checkpoint_before: None,
            checkpoint_after: None,
            usage: None,
            error: None,
        };
        let mut s = TurnState::new(turn, PathBuf::from("."));
        let sub = s.new_item(&AgentItem {
            id: "p1".into(),
            parent_id: None,
            status: ItemStatus::InProgress,
            kind: ItemKind::SubAgent {
                name: None,
                prompt: "x".into(),
                summary: None,
                model: None,
            },
        });
        let child = s.new_item(&AgentItem {
            id: "c1".into(),
            parent_id: Some("p1".into()),
            status: ItemStatus::Completed,
            kind: ItemKind::Notice { text: "x".into() },
        });
        assert_eq!(child.parent_id.as_deref(), Some(sub.id.as_str()));
        assert!(child.completed_at.is_some());
        assert!(sub.completed_at.is_none());
        let orphan = s.new_item(&AgentItem {
            id: "c2".into(),
            parent_id: Some("unknown".into()),
            status: ItemStatus::InProgress,
            kind: ItemKind::Notice { text: "x".into() },
        });
        assert_eq!(orphan.parent_id, None);
    }
}
