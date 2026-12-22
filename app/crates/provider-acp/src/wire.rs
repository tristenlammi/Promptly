//! The parts of the Agent Client Protocol (version 1) this client reads and writes, written
//! from the specification's JSON schema (`schema/v1/schema.json` of
//! `agentclientprotocol/agent-client-protocol`, commit `e77d2c92`, schema 1.37.0).
//!
//! Every type is tolerant the way the schema's own `x-deserialize-default-on-error` and
//! `x-deserialize-skip-invalid-items` ask: unknown fields are ignored, a field of the wrong
//! shape falls back to its default instead of failing the whole message, an invalid item of
//! a list is skipped, and an enum value this client does not know becomes `Unknown`.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

/// The protocol version this client speaks.
pub const PROTOCOL_VERSION: u64 = 1;

/// JSON-RPC error codes ACP gives a meaning (the specification's "Errors" page).
pub mod codes {
    pub const PARSE_ERROR: i64 = -32700;
    pub const INVALID_REQUEST: i64 = -32600;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL_ERROR: i64 = -32603;
    pub const REQUEST_CANCELLED: i64 = -32800;
    pub const AUTH_REQUIRED: i64 = -32000;
    pub const RESOURCE_NOT_FOUND: i64 = -32002;
}

/// A field that falls back to its default when it is missing, `null` or of the wrong shape.
pub(crate) fn lenient<'de, D, T>(d: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned + Default,
{
    let v = Value::deserialize(d)?;
    Ok(T::deserialize(v).unwrap_or_default())
}

/// A list whose items that do not parse are skipped; anything that is not a list is empty.
pub(crate) fn lenient_vec<'de, D, T>(d: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    let v = Value::deserialize(d)?;
    Ok(match v {
        Value::Array(items) => items
            .into_iter()
            .filter_map(|i| T::deserialize(i).ok())
            .collect(),
        _ => Vec::new(),
    })
}

/// Like [`lenient_vec`], but keeps "absent" apart from "empty": `None` when the field is not
/// a list at all.
pub(crate) fn lenient_opt_vec<'de, D, T>(d: D) -> Result<Option<Vec<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    let v = Value::deserialize(d)?;
    Ok(match v {
        Value::Array(items) => Some(
            items
                .into_iter()
                .filter_map(|i| T::deserialize(i).ok())
                .collect(),
        ),
        _ => None,
    })
}

/// Parse `v` as `T`, or `T::default()` when it does not fit.
pub(crate) fn parse_or_default<T: DeserializeOwned + Default>(v: &Value) -> T {
    T::deserialize(v.clone()).unwrap_or_default()
}

// ---------------------------------------------------------------------------------------
// Initialization

/// What this client tells the agent in `initialize`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitializeRequest {
    pub protocol_version: u64,
    pub client_capabilities: ClientCapabilities,
    pub client_info: Implementation,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientCapabilities {
    pub fs: FileSystemCapabilities,
    pub terminal: bool,
    pub auth: ClientAuthCapabilities,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSystemCapabilities {
    pub read_text_file: bool,
    pub write_text_file: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientAuthCapabilities {
    pub terminal: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Implementation {
    #[serde(default, deserialize_with = "lenient")]
    pub name: String,
    #[serde(
        default,
        deserialize_with = "lenient",
        skip_serializing_if = "Option::is_none"
    )]
    pub title: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    pub version: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitializeResponse {
    #[serde(default, deserialize_with = "lenient")]
    pub protocol_version: Option<u64>,
    #[serde(default, deserialize_with = "lenient")]
    pub agent_capabilities: AgentCapabilities,
    #[serde(default, deserialize_with = "lenient_vec")]
    pub auth_methods: Vec<AuthMethod>,
    #[serde(default, deserialize_with = "lenient")]
    pub agent_info: Option<Implementation>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCapabilities {
    #[serde(default, deserialize_with = "lenient")]
    pub load_session: bool,
    #[serde(default, deserialize_with = "lenient")]
    pub prompt_capabilities: PromptCapabilities,
    #[serde(default, deserialize_with = "lenient")]
    pub session_capabilities: SessionCapabilities,
    #[serde(default, deserialize_with = "lenient")]
    pub auth: AgentAuthCapabilities,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptCapabilities {
    #[serde(default, deserialize_with = "lenient")]
    pub image: bool,
    #[serde(default, deserialize_with = "lenient")]
    pub audio: bool,
    #[serde(default, deserialize_with = "lenient")]
    pub embedded_context: bool,
}

/// Each capability is advertised by an object (`{}`); `null` or absent means not supported.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCapabilities {
    #[serde(default, deserialize_with = "lenient")]
    pub resume: Option<serde_json::Map<String, Value>>,
    #[serde(default, deserialize_with = "lenient")]
    pub close: Option<serde_json::Map<String, Value>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAuthCapabilities {
    #[serde(default, deserialize_with = "lenient")]
    pub status: Option<serde_json::Map<String, Value>>,
}

/// One way to sign in. This client never runs one: it only reads them to say how to sign in.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthMethod {
    #[serde(default, deserialize_with = "lenient")]
    pub id: String,
    #[serde(default, deserialize_with = "lenient")]
    pub name: String,
    #[serde(default, deserialize_with = "lenient")]
    pub description: Option<String>,
    /// `terminal` or `agent` (the default when absent), or something newer.
    #[serde(default, rename = "type", deserialize_with = "lenient")]
    pub kind: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    pub args: Vec<String>,
}

/// The answer to `auth/status` (only asked when the agent advertises `auth.status`).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatusResponse {
    #[serde(default, deserialize_with = "lenient")]
    pub state: String,
    #[serde(default, deserialize_with = "lenient_vec")]
    pub accounts: Vec<AuthAccount>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthAccount {
    #[serde(default, deserialize_with = "lenient")]
    pub label: String,
    #[serde(default, deserialize_with = "lenient")]
    pub active: bool,
    #[serde(default, deserialize_with = "lenient")]
    pub name: Option<String>,
}

// ---------------------------------------------------------------------------------------
// Session setup

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewSessionRequest {
    pub cwd: String,
    pub mcp_servers: Vec<Value>,
}

/// `session/load` and `session/resume` take the same parameters.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadSessionRequest {
    pub session_id: String,
    pub cwd: String,
    pub mcp_servers: Vec<Value>,
}

/// What `session/new`, `session/load` and `session/resume` answer (the last two without a
/// session id).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSetup {
    #[serde(default, deserialize_with = "lenient")]
    pub session_id: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    pub modes: Option<SessionModeState>,
    #[serde(default, deserialize_with = "lenient_opt_vec")]
    pub config_options: Option<Vec<ConfigOption>>,
    /// Not in the current specification: the older unstable "session models" shape that some
    /// agents (Gemini CLI) still send. Read so their models can be listed and chosen.
    #[serde(default, deserialize_with = "lenient")]
    pub models: Option<LegacyModels>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionModeState {
    #[serde(default, deserialize_with = "lenient")]
    pub current_mode_id: String,
    #[serde(default, deserialize_with = "lenient_vec")]
    pub available_modes: Vec<SessionMode>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMode {
    #[serde(default, deserialize_with = "lenient")]
    pub id: String,
    #[serde(default, deserialize_with = "lenient")]
    pub name: String,
    #[serde(default, deserialize_with = "lenient")]
    pub description: Option<String>,
}

/// One session configuration option (`configOptions`). Only `select` options are used.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigOption {
    #[serde(default, deserialize_with = "lenient")]
    pub id: String,
    #[serde(default, deserialize_with = "lenient")]
    pub name: String,
    #[serde(default, deserialize_with = "lenient")]
    pub description: Option<String>,
    /// `mode`, `model`, `model_config`, `speed`, `thought_level`, `_custom`, or newer.
    #[serde(default, deserialize_with = "lenient")]
    pub category: Option<String>,
    #[serde(default, rename = "type", deserialize_with = "lenient")]
    pub kind: String,
    #[serde(default)]
    pub current_value: Value,
    /// A flat list of values or a list of groups of values.
    #[serde(default)]
    pub options: Value,
}

/// One value of a `select` option.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectValue {
    #[serde(default, deserialize_with = "lenient")]
    pub value: String,
    #[serde(default, deserialize_with = "lenient")]
    pub name: String,
    #[serde(default, deserialize_with = "lenient")]
    pub description: Option<String>,
}

impl ConfigOption {
    pub fn is_select(&self) -> bool {
        self.kind == "select"
    }

    pub fn category_is(&self, category: &str) -> bool {
        self.category.as_deref() == Some(category)
    }

    /// The current value of a `select` option.
    pub fn current(&self) -> Option<&str> {
        self.current_value.as_str()
    }

    /// Every value of a `select` option, groups flattened, in order.
    pub fn values(&self) -> Vec<SelectValue> {
        let Value::Array(items) = &self.options else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for item in items {
            if let Some(Value::Array(inner)) = item.get("options") {
                out.extend(
                    inner
                        .iter()
                        .filter_map(|v| SelectValue::deserialize(v.clone()).ok())
                        .filter(|v| !v.value.is_empty()),
                );
            } else if let Ok(v) = SelectValue::deserialize(item.clone()) {
                if !v.value.is_empty() {
                    out.push(v);
                }
            }
        }
        out
    }
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyModels {
    #[serde(default, deserialize_with = "lenient")]
    pub current_model_id: Option<String>,
    #[serde(default, deserialize_with = "lenient_vec")]
    pub available_models: Vec<LegacyModel>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyModel {
    #[serde(default, deserialize_with = "lenient")]
    pub model_id: String,
    #[serde(default, deserialize_with = "lenient")]
    pub name: String,
    #[serde(default, deserialize_with = "lenient")]
    pub description: Option<String>,
}

// ---------------------------------------------------------------------------------------
// Prompt turn

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptResponse {
    #[serde(default, deserialize_with = "lenient")]
    pub stop_reason: StopReason,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
    EndTurn,
    MaxTokens,
    MaxTurnRequests,
    Refusal,
    Cancelled,
    #[default]
    #[serde(other)]
    Unknown,
}

/// A content block, as the agent sends it (in message chunks and tool call content).
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentBlock {
    Text {
        #[serde(default, deserialize_with = "lenient")]
        text: String,
    },
    Image {
        #[serde(default, rename = "mimeType", deserialize_with = "lenient")]
        mime_type: String,
    },
    Audio {},
    ResourceLink {
        #[serde(default, deserialize_with = "lenient")]
        name: String,
        #[serde(default, deserialize_with = "lenient")]
        uri: String,
    },
    Resource {
        #[serde(default)]
        resource: Value,
    },
    #[default]
    #[serde(other)]
    Unknown,
}

impl ContentBlock {
    /// The block as text to show: the text itself, or a short stand-in for what is not text.
    pub fn display_text(&self) -> String {
        match self {
            ContentBlock::Text { text } => text.clone(),
            ContentBlock::Image { .. } => "[image]".into(),
            ContentBlock::Audio {} => "[audio]".into(),
            ContentBlock::ResourceLink { name, uri } => {
                if name.is_empty() {
                    uri.clone()
                } else {
                    format!("[{name}]({uri})")
                }
            }
            ContentBlock::Resource { resource } => resource
                .get("text")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| {
                    resource
                        .get("uri")
                        .and_then(Value::as_str)
                        .map(|u| format!("[{u}]"))
                })
                .unwrap_or_default(),
            ContentBlock::Unknown => String::new(),
        }
    }
}

/// `agent_message_chunk`, `agent_thought_chunk`, `user_message_chunk`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentChunk {
    #[serde(default, deserialize_with = "lenient")]
    pub content: ContentBlock,
    #[serde(default, deserialize_with = "lenient")]
    pub message_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolKind {
    Read,
    Edit,
    Delete,
    Move,
    Search,
    Execute,
    Think,
    Fetch,
    SwitchMode,
    Other,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    Pending,
    InProgress,
    Completed,
    Failed,
    #[serde(other)]
    Unknown,
}

/// The fields of a `tool_call` or a `tool_call_update` (the permission request carries the
/// latter too). Everything but the id is optional; on an update an absent field leaves the
/// value as it was.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallFields {
    #[serde(default, deserialize_with = "lenient")]
    pub tool_call_id: String,
    #[serde(default, deserialize_with = "lenient")]
    pub title: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    pub name: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    pub kind: Option<ToolKind>,
    #[serde(default, deserialize_with = "lenient")]
    pub status: Option<ToolStatus>,
    #[serde(default, deserialize_with = "lenient_opt_vec")]
    pub content: Option<Vec<ToolCallContent>>,
    #[serde(default, deserialize_with = "lenient_opt_vec")]
    pub locations: Option<Vec<ToolCallLocation>>,
    #[serde(default)]
    pub raw_input: Option<Value>,
    #[serde(default)]
    pub raw_output: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToolCallContent {
    Content {
        #[serde(default, deserialize_with = "lenient")]
        content: ContentBlock,
    },
    Diff {
        #[serde(default, deserialize_with = "lenient")]
        path: String,
        #[serde(default, rename = "oldText", deserialize_with = "lenient")]
        old_text: Option<String>,
        #[serde(default, rename = "newText", deserialize_with = "lenient")]
        new_text: String,
    },
    Terminal {
        #[serde(default, rename = "terminalId", deserialize_with = "lenient")]
        terminal_id: String,
    },
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallLocation {
    #[serde(default, deserialize_with = "lenient")]
    pub path: String,
    #[serde(default, deserialize_with = "lenient")]
    pub line: Option<u32>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    #[serde(default, deserialize_with = "lenient_vec")]
    pub entries: Vec<PlanEntry>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanEntry {
    #[serde(default, deserialize_with = "lenient")]
    pub content: String,
    #[serde(default, deserialize_with = "lenient")]
    pub status: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableCommandsUpdate {
    #[serde(default, deserialize_with = "lenient_vec")]
    pub available_commands: Vec<AvailableCommand>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableCommand {
    #[serde(default, deserialize_with = "lenient")]
    pub name: String,
    #[serde(default, deserialize_with = "lenient")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentModeUpdate {
    #[serde(default, deserialize_with = "lenient")]
    pub current_mode_id: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigOptionUpdate {
    #[serde(default, deserialize_with = "lenient_vec")]
    pub config_options: Vec<ConfigOption>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageUpdate {
    #[serde(default, deserialize_with = "lenient")]
    pub used: Option<u64>,
    #[serde(default, deserialize_with = "lenient")]
    pub size: Option<u64>,
    #[serde(default, deserialize_with = "lenient")]
    pub cost: Option<Cost>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cost {
    #[serde(default, deserialize_with = "lenient")]
    pub amount: f64,
    #[serde(default, deserialize_with = "lenient")]
    pub currency: String,
}

/// A live `notice` update. This client does not advertise `session.notices`, so an agent
/// should not send one; if one comes anyway it is shown.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoticeUpdate {
    #[serde(default, deserialize_with = "lenient")]
    pub title: String,
    #[serde(default, deserialize_with = "lenient")]
    pub description: Option<String>,
}

// ---------------------------------------------------------------------------------------
// Permission

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestPermissionRequest {
    #[serde(default, deserialize_with = "lenient")]
    pub session_id: String,
    #[serde(default, deserialize_with = "lenient")]
    pub tool_call: ToolCallFields,
    #[serde(default, deserialize_with = "lenient_vec")]
    pub options: Vec<PermissionOption>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionOption {
    pub option_id: String,
    #[serde(default, deserialize_with = "lenient")]
    pub name: String,
    #[serde(
        default = "unknown_permission",
        deserialize_with = "lenient_permission"
    )]
    pub kind: PermissionKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionKind {
    AllowOnce,
    AllowAlways,
    RejectOnce,
    RejectAlways,
    #[serde(other)]
    Unknown,
}

fn unknown_permission() -> PermissionKind {
    PermissionKind::Unknown
}

fn lenient_permission<'de, D: Deserializer<'de>>(d: D) -> Result<PermissionKind, D::Error> {
    let v = Value::deserialize(d)?;
    Ok(PermissionKind::deserialize(v).unwrap_or(PermissionKind::Unknown))
}

/// The answer to `session/request_permission`.
pub fn permission_selected(option_id: &str) -> Value {
    serde_json::json!({ "outcome": { "outcome": "selected", "optionId": option_id } })
}

/// The answer to `session/request_permission` when the turn was stopped.
pub fn permission_cancelled() -> Value {
    serde_json::json!({ "outcome": { "outcome": "cancelled" } })
}

// ---------------------------------------------------------------------------------------
// Client file system (only served when an agent's `client_fs` switch is on)

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadTextFileRequest {
    #[serde(default, deserialize_with = "lenient")]
    pub path: String,
    #[serde(default, deserialize_with = "lenient")]
    pub line: Option<u32>,
    #[serde(default, deserialize_with = "lenient")]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteTextFileRequest {
    #[serde(default, deserialize_with = "lenient")]
    pub path: String,
    #[serde(default, deserialize_with = "lenient")]
    pub content: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unknown_fields_and_wrong_shapes_do_not_fail_the_message() {
        let r: InitializeResponse = serde_json::from_value(json!({
            "protocolVersion": 1,
            "agentCapabilities": {
                "loadSession": "yes please",
                "promptCapabilities": {"image": true, "video": true},
                "sessionCapabilities": {"resume": {}, "close": null, "future": {}},
                "auth": {"status": {}}
            },
            "authMethods": [{"id": "a", "name": "A"}, 7, {"id": "t", "name": "T", "type": "terminal", "args": ["--login"]}],
            "agentInfo": {"name": "x", "version": "1.2.3"},
            "somethingNew": true
        }))
        .unwrap();
        assert_eq!(r.protocol_version, Some(1));
        assert!(!r.agent_capabilities.load_session);
        assert!(r.agent_capabilities.prompt_capabilities.image);
        assert!(r.agent_capabilities.session_capabilities.resume.is_some());
        assert!(r.agent_capabilities.session_capabilities.close.is_none());
        assert!(r.agent_capabilities.auth.status.is_some());
        assert_eq!(r.auth_methods.len(), 2);
        assert_eq!(r.auth_methods[1].args, vec!["--login".to_string()]);
    }

    #[test]
    fn unknown_enum_values_become_unknown() {
        let f: ToolCallFields = serde_json::from_value(json!({
            "toolCallId": "t", "kind": "teleport", "status": "levitating",
            "content": [{"type": "hologram"}, {"type": "diff", "path": "/a", "newText": "x"}]
        }))
        .unwrap();
        assert_eq!(f.kind, Some(ToolKind::Unknown));
        assert_eq!(f.status, Some(ToolStatus::Unknown));
        let content = f.content.unwrap();
        assert_eq!(content[0], ToolCallContent::Unknown);
        assert!(matches!(content[1], ToolCallContent::Diff { .. }));
        let s: PromptResponse = serde_json::from_value(json!({"stopReason": "nap"})).unwrap();
        assert_eq!(s.stop_reason, StopReason::Unknown);
        let p: PermissionOption =
            serde_json::from_value(json!({"optionId": "o", "name": "O", "kind": "maybe"})).unwrap();
        assert_eq!(p.kind, PermissionKind::Unknown);
    }

    #[test]
    fn select_values_flatten_groups() {
        let o: ConfigOption = serde_json::from_value(json!({
            "id": "model", "name": "Model", "category": "model", "type": "select",
            "currentValue": "b",
            "options": [
                {"group": "g1", "name": "G1", "options": [{"value": "a", "name": "A"}]},
                {"group": "g2", "name": "G2", "options": [{"value": "b", "name": "B"}]}
            ]
        }))
        .unwrap();
        let values: Vec<String> = o.values().into_iter().map(|v| v.value).collect();
        assert_eq!(values, vec!["a", "b"]);
        assert_eq!(o.current(), Some("b"));
    }
}
