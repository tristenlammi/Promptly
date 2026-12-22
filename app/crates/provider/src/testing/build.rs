//! Builders for the items and events tests and fakes spell out most often.

use pp_protocol::common::{ChangeKind, FileDiff};
use pp_protocol::timeline::{DeltaField, ItemKind, ItemStatus, TodoEntry, TodoStatus};
use serde_json::json;

use crate::{AgentEvent, AgentItem};

/// An item with the given id, status and kind and no parent.
pub fn item(id: &str, status: ItemStatus, kind: ItemKind) -> AgentItem {
    AgentItem {
        id: id.to_owned(),
        parent_id: None,
        status,
        kind,
    }
}

/// The same item, as the work of the sub-agent `parent_id`.
pub fn with_parent(mut item: AgentItem, parent_id: &str) -> AgentItem {
    item.parent_id = Some(parent_id.to_owned());
    item
}

/// The same item with another status.
pub fn with_status(mut item: AgentItem, status: ItemStatus) -> AgentItem {
    item.status = status;
    item
}

/// An assistant message, completed, holding `text`.
pub fn assistant_message(id: &str, text: &str) -> AgentItem {
    item(
        id,
        ItemStatus::Completed,
        ItemKind::AssistantMessage { text: text.into() },
    )
}

/// An assistant message that has just started: in progress, no text yet.
pub fn assistant_message_started(id: &str) -> AgentItem {
    item(
        id,
        ItemStatus::InProgress,
        ItemKind::AssistantMessage {
            text: String::new(),
        },
    )
}

/// Reasoning, completed, holding `text`.
pub fn reasoning(id: &str, text: &str) -> AgentItem {
    item(
        id,
        ItemStatus::Completed,
        ItemKind::Reasoning { text: text.into() },
    )
}

/// A command that has just started: in progress, no output, no exit code.
pub fn command_started(id: &str, command: &str) -> AgentItem {
    item(
        id,
        ItemStatus::InProgress,
        ItemKind::Command {
            command: command.into(),
            cwd: None,
            output: String::new(),
            exit_code: None,
            duration_ms: None,
        },
    )
}

/// A command that has finished.
pub fn command_done(id: &str, command: &str, output: &str, exit_code: i32) -> AgentItem {
    item(
        id,
        if exit_code == 0 {
            ItemStatus::Completed
        } else {
            ItemStatus::Failed
        },
        ItemKind::Command {
            command: command.into(),
            cwd: None,
            output: output.into(),
            exit_code: Some(exit_code),
            duration_ms: Some(1),
        },
    )
}

/// One file's change, with a patch of the given text (not checked here).
pub fn file_diff(
    path: &str,
    change: ChangeKind,
    added: u32,
    removed: u32,
    patch: &str,
) -> FileDiff {
    FileDiff {
        path: path.into(),
        old_path: None,
        change,
        added,
        removed,
        binary: false,
        patch: Some(patch.into()),
    }
}

/// A completed file change.
pub fn file_change(id: &str, changes: Vec<FileDiff>) -> AgentItem {
    item(id, ItemStatus::Completed, ItemKind::FileChange { changes })
}

/// A to-do list with the given entries.
pub fn todos(id: &str, status: ItemStatus, entries: &[(&str, TodoStatus)]) -> AgentItem {
    item(
        id,
        status,
        ItemKind::Todos {
            entries: entries
                .iter()
                .map(|(text, status)| TodoEntry {
                    text: (*text).into(),
                    status: *status,
                })
                .collect(),
        },
    )
}

/// A sub-agent that has just started.
pub fn sub_agent_started(id: &str, name: &str, prompt: &str) -> AgentItem {
    item(
        id,
        ItemStatus::InProgress,
        ItemKind::SubAgent {
            name: Some(name.into()),
            prompt: prompt.into(),
            summary: None,
            model: None,
        },
    )
}

/// A generic tool call, completed.
pub fn tool(id: &str, name: &str) -> AgentItem {
    item(
        id,
        ItemStatus::Completed,
        ItemKind::Tool {
            name: name.into(),
            server: None,
            title: None,
            input: json!({}),
            output: None,
        },
    )
}

/// A notice, completed.
pub fn notice(id: &str, text: &str) -> AgentItem {
    item(
        id,
        ItemStatus::Completed,
        ItemKind::Notice { text: text.into() },
    )
}

/// `ItemStarted` for an item (its status is whatever the item has).
pub fn started(item: AgentItem) -> AgentEvent {
    AgentEvent::ItemStarted { item }
}

/// `ItemCompleted` for an item.
pub fn completed(item: AgentItem) -> AgentEvent {
    AgentEvent::ItemCompleted { item }
}

/// A text delta.
pub fn text_delta(item_id: &str, text: &str) -> AgentEvent {
    AgentEvent::ItemDelta {
        item_id: item_id.into(),
        field: DeltaField::Text,
        text: text.into(),
    }
}

/// An output delta.
pub fn output_delta(item_id: &str, text: &str) -> AgentEvent {
    AgentEvent::ItemDelta {
        item_id: item_id.into(),
        field: DeltaField::Output,
        text: text.into(),
    }
}

/// `TurnCompleted` with the outcome `Completed`.
pub fn turn_completed() -> AgentEvent {
    AgentEvent::TurnCompleted {
        outcome: crate::TurnOutcome::Completed,
    }
}
