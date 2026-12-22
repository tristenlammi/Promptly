//! The frames on the socket. JSON text frames, one object each.
//!
//! The UI connects to `ws://127.0.0.1:<port>/ws?token=<token>`. The engine binds loopback
//! only and refuses a connection without the token it printed at start.
//!
//! * UI to engine: [`RequestFrame`] `{"id": 7, "method": "projects.list", "params": {}}`
//! * engine to UI: [`ResponseFrame`] `{"id": 7, "result": {...}}` or `{"id": 7, "error": {...}}`
//! * engine to UI: [`EventFrame`] `{"event": "thread.item", "data": {...}}`
//!
//! A frame with `id` is a response; a frame with `event` is an event. Every connected UI gets
//! every event (there is one person and it is their computer). After a reconnect the UI asks
//! again for what it shows (`threads.get`), it does not replay.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct RequestFrame {
    pub id: u32,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ResponseFrame {
    pub id: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<ApiError>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct EventFrame {
    pub event: String,
    pub data: Value,
}

/// Why a request was refused. `code` is for programs, `message` is a plain sentence a person
/// can be shown as it is.
#[derive(Debug, Clone, Serialize, Deserialize, TS, thiserror::Error)]
#[error("{code}: {message}")]
#[ts(export, optional_fields = nullable)]
pub struct ApiError {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub detail: Option<Value>,
}

impl ApiError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            detail: None,
        }
    }
    pub fn with_detail(mut self, detail: Value) -> Self {
        self.detail = Some(detail);
        self
    }
    /// The thing named does not exist (a thread, a project, a file).
    pub fn not_found(what: impl Into<String>) -> Self {
        Self::new(codes::NOT_FOUND, what)
    }
    /// The request itself is wrong (a missing field, a path outside the workspace).
    pub fn invalid(why: impl Into<String>) -> Self {
        Self::new(codes::INVALID, why)
    }
    /// It cannot be done now (a turn is already running, the file is open elsewhere).
    pub fn conflict(why: impl Into<String>) -> Self {
        Self::new(codes::CONFLICT, why)
    }
    /// Something went wrong inside the engine.
    pub fn internal(why: impl Into<String>) -> Self {
        Self::new(codes::INTERNAL, why)
    }
}

/// The error codes used across areas. An area may add its own (`git_no_remote`, ...).
pub mod codes {
    pub const NOT_FOUND: &str = "not_found";
    pub const INVALID: &str = "invalid";
    pub const CONFLICT: &str = "conflict";
    pub const INTERNAL: &str = "internal";
    pub const UNKNOWN_METHOD: &str = "unknown_method";
    /// The provider's program is not installed, or the person is not signed in to it.
    pub const PROVIDER_UNAVAILABLE: &str = "provider_unavailable";
}
