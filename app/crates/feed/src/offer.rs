//! Which agents and models are offered.

use std::collections::BTreeMap;

use pp_protocol::api::providers::{AuthStatus, ModelInfo, ProviderInfo};
use pp_provider::OTHER_COMPUTER;
use serde::Serialize;
use serde_json::{json, Value};

/// The id sent for "whatever the agent uses by itself", when it does not list its models.
pub const DEFAULT_MODEL: &str = "default";

/// One agent on this computer, for the person to tick.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Choice {
    pub id: String,
    pub name: String,
    pub on: bool,
    /// Installed, signed in and working.
    pub ready: bool,
}

/// Whether an agent is offered before the person has said anything. Only the two whose
/// makers' rules for one person's own use were read and leave room for this. Google's name
/// "a raw model proxy" as something Antigravity may not be used as, so that is the person's
/// own call to make, and the settings say so beside the switch.
fn on_at_first(id: &str) -> bool {
    matches!(id, "claude" | "codex")
}

fn is_on(id: &str, chosen: &BTreeMap<String, bool>) -> bool {
    chosen.get(id).copied().unwrap_or_else(|| on_at_first(id))
}

fn ready(p: &ProviderInfo) -> bool {
    // One that is on another computer is offered by that one.
    p.installed
        && p.id != OTHER_COMPUTER
        && p.problem.is_none()
        && p.auth.status != AuthStatus::SignedOut
}

pub fn choices(found: &[ProviderInfo], chosen: &BTreeMap<String, bool>) -> Vec<Choice> {
    found
        .iter()
        .filter(|p| p.installed && p.id != OTHER_COMPUTER)
        .map(|p| Choice {
            id: p.id.clone(),
            name: p.name.clone(),
            on: is_on(&p.id, chosen),
            ready: ready(p),
        })
        .collect()
}

/// Whether this agent may answer now.
pub fn allowed(id: &str, found: &[ProviderInfo], chosen: &BTreeMap<String, bool>) -> bool {
    is_on(id, chosen) && found.iter().any(|p| p.id == id && ready(p))
}

/// Whether an agent can be given Promptly's tools. Codex takes tool servers from its own
/// settings only.
pub fn takes_tools(id: &str) -> bool {
    id != "codex"
}

/// The `models` message for the server.
pub fn message(found: &[ProviderInfo], chosen: &BTreeMap<String, bool>) -> Value {
    let agents: Vec<Value> = found
        .iter()
        .filter(|p| ready(p) && is_on(&p.id, chosen))
        .map(|p| {
            let models: Vec<Value> = if p.models.is_empty() {
                vec![json!({ "id": DEFAULT_MODEL, "name": p.name, "effort": false })]
            } else {
                p.models.iter().map(|m| model(p, m)).collect()
            };
            json!({ "id": p.id, "name": p.name, "tools": takes_tools(&p.id), "models": models })
        })
        .collect();
    json!({ "t": "models", "agents": agents })
}

fn model(agent: &ProviderInfo, m: &ModelInfo) -> Value {
    // "Default" says something in the agent's own list, but not among a server's models.
    let name = if m.id == DEFAULT_MODEL {
        format!("{} (its default model)", agent.name)
    } else {
        m.name.clone()
    };
    json!({ "id": m.id, "name": name, "effort": !m.efforts.is_empty() })
}
