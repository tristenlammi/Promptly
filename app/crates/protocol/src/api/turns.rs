//! Turns: sending a message, stopping, and answering what the agent asks.
//!
//! What happens during a turn arrives as the `thread.*` events of [`super::threads`].

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{Effort, Empty, Mode};
use crate::methods;
use crate::timeline::{Answer, ApprovalDecision, InputPart};

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TurnsStartParams {
    pub thread_id: String,
    pub input: Vec<InputPart>,
    /// For this turn and the ones after it (the same as `threads.update` first).
    pub model: Option<String>,
    pub effort: Option<Effort>,
    pub mode: Option<Mode>,
    /// When a turn is running: hand the message to the agent now, into that turn, if the
    /// agent can take it. If it cannot, the message waits its turn as usual (`queued`).
    #[serde(default)]
    pub steer: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TurnsStartResult {
    /// The turn the message belongs to: a new one, or the running one when `steered`.
    pub turn_id: String,
    /// True when a turn was already running: this message waits its turn and starts when
    /// that one ends. It is listed in `ThreadsGetResult::queued` until then.
    pub queued: bool,
    /// True when the message was handed to the running turn (`steer`).
    #[serde(default)]
    pub steered: Option<bool>,
}

/// One waiting message of a thread.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TurnsQueuedParams {
    pub thread_id: String,
    /// The `turn_id` `turns.start` answered with.
    pub turn_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TurnsInterruptParams {
    pub thread_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TurnsApproveParams {
    pub thread_id: String,
    pub request_id: String,
    pub decision: ApprovalDecision,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TurnsAnswerParams {
    pub thread_id: String,
    pub request_id: String,
    pub answers: Vec<Answer>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TurnsAttachParams {
    pub thread_id: String,
    /// The file's name, for its extension.
    pub name: String,
    pub mime: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TurnsAttachResult {
    /// Where the engine saved it: what goes in an `InputPart::Image`.
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TurnsReadAttachmentParams {
    pub thread_id: String,
    /// The path `turns.attach` gave (as it is in an `InputPart::Image`).
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TurnsReadAttachmentResult {
    pub data_base64: String,
    /// From the file's extension; `application/octet-stream` when it is not a picture.
    pub mime: String,
}

methods! {
    TurnsStart = "turns.start": TurnsStartParams => TurnsStartResult;
    /// Stops the running turn. Messages still waiting stay waiting.
    TurnsInterrupt = "turns.interrupt": TurnsInterruptParams => Empty;
    TurnsApprove = "turns.approve": TurnsApproveParams => Empty;
    TurnsAnswer = "turns.answer": TurnsAnswerParams => Empty;
    /// Saves a pasted or dropped picture so a turn can name it.
    TurnsAttach = "turns.attach": TurnsAttachParams => TurnsAttachResult;
    /// Reads back a picture attached to one of the thread's messages, to show it. Only a
    /// file in that thread's own attachments is served (at most 20 MB).
    TurnsReadAttachment = "turns.read_attachment": TurnsReadAttachmentParams => TurnsReadAttachmentResult;
    /// Takes back a message that is still waiting. Refused once it has started.
    TurnsCancelQueued = "turns.cancel_queued": TurnsQueuedParams => Empty;
    /// Sends a message that is held (it was waiting when the app last stopped, see
    /// `QueuedMessage::held`): it starts now, or waits behind the running turn.
    TurnsSendQueued = "turns.send_queued": TurnsQueuedParams => TurnsStartResult;
    /// Moves a waiting message to the front: it is the next to start. A held message is
    /// sent by this too.
    TurnsQueueFirst = "turns.queue_first": TurnsQueuedParams => Empty;
}
