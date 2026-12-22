//! `probe`: is the program here, which version, does it speak ACP, is the person signed in
//! (only when the agent can say so without anything being created), and what the last
//! session reported.
//!
//! An agent says which models it has only when a conversation is opened. So the first time
//! the app meets an agent whose models it does not know, it opens one empty conversation in
//! a folder of its own under the temporary folder, reads the models from the answer, closes
//! it, and keeps the list on disk: once for each agent, not at every start.
//!
//! What is safe: `--version`, `initialize` (the specification makes it the free handshake)
//! and, only when the agent advertises `auth.status`, `auth/status` (the specification says
//! it is read-only and the agent must not change any state for it). `session/new` is not
//! sent at every look: it creates a conversation the agent may keep on disk (OpenCode lists
//! them), so signed-in state stays `Unknown` for an agent without `auth.status`. Only when
//! the one time it is asked for its models it answers that it wants a sign-in is it known to
//! be signed out, and it is asked again at
//! each look until that is put right.

use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use pp_protocol::api::providers::{AuthState, AuthStatus, Capabilities, ProviderInfo};
use pp_provider::process::{find_program, run_capture};
use serde_json::json;

use crate::agents::AcpAgent;
use crate::conn::{connect, initialize};
use crate::jsonrpc::{CallError, Incoming, RpcError};
use crate::wire::{AuthStatusResponse, InitializeResponse};
use crate::AgentCache;

const VERSION_LIMIT: Duration = Duration::from_secs(5);
const INITIALIZE_LIMIT: Duration = Duration::from_secs(5);
const STATUS_LIMIT: Duration = Duration::from_secs(3);
/// Asking an agent for its models, the one time it is done.
const MODELS_LIMIT: Duration = Duration::from_secs(20);
/// Everything together, whatever happens.
const PROBE_LIMIT: Duration = Duration::from_secs(8);

/// What the handshake learned.
struct Handshake {
    init: InitializeResponse,
    status: Option<AuthStatusResponse>,
}

pub(crate) async fn probe(agent: &AcpAgent, cache: &Arc<Mutex<AgentCache>>) -> ProviderInfo {
    let mut info = pp_provider::not_installed(agent.id, agent.name);
    info.install_hint = Some(agent.install_hint());
    info.sign_in_hint = Some(agent.sign_in_hint(None));
    let Some(path) = find_program(agent.program) else {
        return info;
    };
    info.installed = true;
    info.path = Some(path.display().to_string());

    let both = async { tokio::join!(version(agent, &path), handshake(agent, &path)) };
    let (version, handshake) = match tokio::time::timeout(PROBE_LIMIT, both).await {
        Ok(r) => r,
        Err(_) => (
            None,
            Err(format!(
                "{} did not answer in time when the app checked on it.",
                agent.name
            )),
        ),
    };
    info.version = version;

    let cached = {
        let mut c = cache.lock().unwrap_or_else(PoisonError::into_inner);
        c.load(agent.id);
        c.clone()
    };
    info.models = cached.models;
    let mut caps = Capabilities {
        plan_mode: cached.plan_mode.unwrap_or(!agent.modes.plan.is_empty()),
        approvals: true,
        questions: false,
        images: false,
        resume: false,
        interrupt: true,
        slash_commands: cached.commands,
        // Every ACP agent must support MCP servers over stdio.
        mcp: true,
        sub_agents: false,
        side_chat: false,
        goals: false,
        mcp_settings: false,
        fork: false,
        permission_rules: false,
        agent_preview: false,
        custom_agents: false,
        // The team's tools and the project's map reach it as servers it starts itself.
        team_lead: true,
        hooks: false,
        steer: false,
    };
    match handshake {
        Ok(h) => {
            let ac = &h.init.agent_capabilities;
            caps.images = ac.prompt_capabilities.image;
            caps.resume = ac.load_session || ac.session_capabilities.resume.is_some();
            if info.version.is_none() {
                info.version = h
                    .init
                    .agent_info
                    .as_ref()
                    .map(|i| i.version.clone())
                    .filter(|v| !v.is_empty());
            }
            if let Some(s) = h.status {
                info.auth = auth_state(&s);
            }
        }
        Err(problem) => info.problem = Some(problem),
    }
    // The models, when no conversation has told them yet: asked for once.
    let signed_out = info.auth.status == AuthStatus::SignedOut;
    let ask = {
        let mut c = cache.lock().unwrap_or_else(PoisonError::into_inner);
        let ask =
            (c.models.is_empty() || c.refused) && !c.asked && info.problem.is_none() && !signed_out;
        if ask {
            c.asked = true;
        }
        ask
    };
    if ask {
        // Not waited for: an agent that is slow to open a conversation does not hold the
        // look at it up. The list is there at the next look, and kept from then on.
        let (agent, path, cache, images) =
            (agent.clone(), path.clone(), cache.clone(), caps.images);
        tokio::spawn(async move {
            let learned = tokio::time::timeout(MODELS_LIMIT, models(&agent, &path, images)).await;
            let mut c = cache.lock().unwrap_or_else(PoisonError::into_inner);
            let was = c.refused;
            match learned {
                Ok(Learned::Models(models)) => {
                    c.refused = false;
                    if !models.is_empty() {
                        c.models = models;
                    }
                }
                Ok(Learned::SignInWanted) => {
                    c.refused = true;
                    // Asked again at the next look: the person may have put it right.
                    c.asked = false;
                }
                Ok(Learned::Nothing) | Err(_) => return,
            }
            c.save(agent.id);
            if !(was && c.refused) {
                crate::LEARNED.notify_one();
            }
        });
    }
    if cached.refused && info.auth.status == AuthStatus::Unknown {
        info.auth.status = AuthStatus::SignedOut;
    }
    info.capabilities = caps;
    info
}

/// What opening a conversation showed.
enum Learned {
    Models(Vec<pp_protocol::api::providers::ModelInfo>),
    SignInWanted,
    Nothing,
}

/// Open one empty conversation to read which models the agent offers, and close it.
async fn models(agent: &AcpAgent, path: &Path, images: bool) -> Learned {
    let cwd = std::env::temp_dir().join("promptly-model-check");
    if tokio::fs::create_dir_all(&cwd).await.is_err() {
        return Learned::Nothing;
    }
    let Ok(conn) = connect(agent, path, &cwd) else {
        return Learned::Nothing;
    };
    let child = conn.child;
    let rpc = conn.rpc;
    let mut incoming = conn.incoming;
    let pump_rpc = rpc.clone();
    let pump = tokio::spawn(async move {
        while let Some(msg) = incoming.recv().await {
            match msg {
                Incoming::Response { id, result } => {
                    pump_rpc.resolve(&id, result);
                }
                Incoming::Request { id, method, .. } => {
                    let _ = pump_rpc
                        .respond(id, Err(RpcError::method_not_found(&method)))
                        .await;
                }
                Incoming::Notification { .. } => {}
            }
        }
        pump_rpc.close();
    });
    let result = async {
        let Ok(init) = initialize(&rpc, agent, INITIALIZE_LIMIT).await else {
            return Learned::Nothing;
        };
        let answer = match rpc
            .call(
                "session/new",
                json!({"cwd": cwd.to_string_lossy(), "mcpServers": []}),
                Some(MODELS_LIMIT),
            )
            .await
        {
            Ok(answer) => answer,
            Err(CallError::Rpc(e)) if e.code == crate::wire::codes::AUTH_REQUIRED => {
                return Learned::SignInWanted
            }
            Err(_) => return Learned::Nothing,
        };
        let Ok(setup) = serde_json::from_value::<crate::wire::SessionSetup>(answer) else {
            return Learned::Nothing;
        };
        let mut options = crate::settings::SessionOptions::default();
        options.apply_setup(&setup);
        if let (Some(id), true) = (
            &setup.session_id,
            init.agent_capabilities.session_capabilities.close.is_some(),
        ) {
            let _ = rpc
                .call(
                    "session/close",
                    json!({"sessionId": id}),
                    Some(STATUS_LIMIT),
                )
                .await;
        }
        Learned::Models(options.models(images))
    }
    .await;
    let _ = child.shutdown(Duration::from_millis(500)).await;
    pump.abort();
    result
}

/// The app's view of an `auth/status` answer. Unknown states are `Unknown`, as the
/// specification asks.
fn auth_state(s: &AuthStatusResponse) -> AuthState {
    let status = match s.state.as_str() {
        "authenticated" | "not_required" => AuthStatus::SignedIn,
        "unauthenticated" => AuthStatus::SignedOut,
        _ => AuthStatus::Unknown,
    };
    let account = s
        .accounts
        .iter()
        .find(|a| a.active)
        .or_else(|| s.accounts.first())
        .map(|a| a.name.clone().unwrap_or_else(|| a.label.clone()))
        .filter(|a| !a.is_empty());
    AuthState {
        status,
        account,
        plan: None,
        method: None,
    }
}

async fn version(agent: &AcpAgent, path: &Path) -> Option<String> {
    let out = run_capture(path, agent.version_args, VERSION_LIMIT)
        .await
        .ok()?;
    if !out.success() {
        return None;
    }
    let text = if out.stdout.trim().is_empty() {
        &out.stderr
    } else {
        &out.stdout
    };
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    Some(line.chars().take(100).collect())
}

/// Start the program in ACP mode, `initialize`, ask `auth/status` if offered, stop it.
async fn handshake(agent: &AcpAgent, path: &Path) -> Result<Handshake, String> {
    // A folder of no consequence to start it in: a probe is not a session.
    let cwd = std::env::temp_dir();
    let conn = connect(agent, path, &cwd).map_err(|e| e.to_string())?;
    let child = conn.child;
    let rpc = conn.rpc;
    let mut incoming = conn.incoming;
    // Answers go to whoever waits; requests are refused; everything else is ignored.
    let pump_rpc = rpc.clone();
    let pump = tokio::spawn(async move {
        while let Some(msg) = incoming.recv().await {
            match msg {
                Incoming::Response { id, result } => {
                    pump_rpc.resolve(&id, result);
                }
                Incoming::Request { id, method, .. } => {
                    let _ = pump_rpc
                        .respond(id, Err(RpcError::method_not_found(&method)))
                        .await;
                }
                Incoming::Notification { .. } => {}
            }
        }
        // The program ended: nothing waiting will be answered.
        pump_rpc.close();
    });
    let result = async {
        let init = initialize(&rpc, agent, INITIALIZE_LIMIT).await?;
        let status = if init.agent_capabilities.auth.status.is_some() {
            rpc.call("auth/status", json!({}), Some(STATUS_LIMIT))
                .await
                .ok()
                .map(|v| serde_json::from_value(v).unwrap_or_default())
        } else {
            None
        };
        Ok(Handshake { init, status })
    }
    .await;
    let _ = child.shutdown(Duration::from_millis(500)).await;
    pump.abort();
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_states_map_and_unknown_stays_unknown() {
        let s = |v| serde_json::from_value::<AuthStatusResponse>(v).unwrap();
        let a = auth_state(&s(json!({"state": "authenticated", "accounts": [
            {"label": "API key"}, {"label": "Pro", "active": true, "name": "octo"}]})));
        assert_eq!(a.status, AuthStatus::SignedIn);
        assert_eq!(a.account.as_deref(), Some("octo"));
        assert_eq!(
            auth_state(&s(json!({"state": "unauthenticated"}))).status,
            AuthStatus::SignedOut
        );
        assert_eq!(
            auth_state(&s(json!({"state": "not_required"}))).status,
            AuthStatus::SignedIn
        );
        assert_eq!(
            auth_state(&s(json!({"state": "_custom"}))).status,
            AuthStatus::Unknown
        );
    }
}
