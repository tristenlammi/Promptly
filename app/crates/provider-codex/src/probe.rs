//! Is Codex here, is the person signed in, which models does it offer.
//!
//! `codex --version` for the version, then a short-lived `codex app-server` asked
//! `account/read` (with `refreshToken: false`, so nothing is refreshed) and `model/list`. No
//! thread and no turn is started, so nothing is spent. The whole look has a time limit and
//! never fails: what could not be learned is `Unknown` or empty.

use std::sync::Arc;
use std::time::Duration;

use pp_protocol::api::providers::{
    AuthState, AuthStatus, Capabilities, Hint, ModelInfo, ProviderInfo,
};
use pp_provider::process::{run_capture, Child};
use serde_json::{json, Value};
use tokio::process::ChildStdin;

use crate::policy::{effort_from_name, initialize_params};
use crate::rpc::{classify, Incoming, RpcClient, METHOD_NOT_FOUND};
use crate::session::Launch;

/// `codex --version`.
const VERSION_WAIT: Duration = Duration::from_secs(5);
/// Everything asked of the app-server, start to finish.
const SERVER_WAIT: Duration = Duration::from_secs(8);
/// One request to it.
const REQUEST_WAIT: Duration = Duration::from_secs(6);
/// The most pages of models read.
const MAX_MODEL_PAGES: usize = 5;

/// What to tell someone who does not have Codex.
pub fn install_hint() -> Hint {
    Hint {
        text: "Install the Codex command-line tool, then sign in to it.".into(),
        command: Some("npm install -g @openai/codex".into()),
        url: Some("https://github.com/openai/codex".into()),
    }
}

/// What to tell someone who is not signed in.
pub fn sign_in_hint() -> Hint {
    Hint {
        text: "Sign in to Codex in a terminal with your ChatGPT account.".into(),
        command: Some("codex login".into()),
        url: None,
    }
}

/// What this adapter can do with Codex.
pub fn capabilities() -> Capabilities {
    Capabilities {
        plan_mode: true,
        approvals: true,
        questions: true,
        images: true,
        resume: true,
        interrupt: true,
        slash_commands: Vec::new(),
        mcp: true,
        sub_agents: true,
        side_chat: false,
        goals: false,
        mcp_settings: false,
        fork: false,
        permission_rules: false,
        agent_preview: false,
        custom_agents: false,
        team_lead: false,
        hooks: false,
        steer: true,
    }
}

/// The look itself. `launch` is `None` when `codex` is not on the PATH.
pub(crate) async fn probe(launch: Option<Launch>) -> ProviderInfo {
    let mut info = pp_provider::not_installed("codex", "Codex");
    info.install_hint = Some(install_hint());
    info.sign_in_hint = Some(sign_in_hint());
    info.capabilities = capabilities();
    let Some(launch) = launch else {
        return info;
    };
    info.installed = true;
    info.path = Some(launch.program.to_string_lossy().into_owned());

    match run_capture(&launch.program, &["--version"], VERSION_WAIT).await {
        Ok(out) if out.success() => info.version = parse_version(&out.stdout),
        Ok(out) => {
            tracing::info!("codex --version exited with {}", out.status);
        }
        Err(e) => {
            info.problem = Some(format!("Codex is installed but didn't run: {e}"));
            return info;
        }
    }

    match tokio::time::timeout(SERVER_WAIT, ask_server(&launch)).await {
        Ok(Ok((account, models))) => {
            if let Some(a) = account {
                info.auth = parse_account(&a);
            }
            info.models = parse_models(&models);
        }
        Ok(Err(problem)) => info.problem = Some(problem),
        Err(_) => {
            tracing::info!("codex: the app-server did not answer the probe in time");
        }
    }
    info
}

/// Start an app-server, ask it the account and the models, stop it.
async fn ask_server(launch: &Launch) -> Result<(Option<Value>, Vec<Value>), String> {
    let cwd = std::env::temp_dir();
    let child = launch
        .spawn(&["app-server"], Some(&cwd))
        .map_err(|e| e.to_string())?;
    let result = talk(&child).await;
    let _ = child.shutdown(Duration::from_secs(1)).await;
    result
}

async fn talk(child: &Child) -> Result<(Option<Value>, Vec<Value>), String> {
    let mut lines = child
        .take_json_lines()
        .ok_or_else(|| "Couldn't read what Codex says.".to_owned())?;
    let rpc: Arc<RpcClient<ChildStdin>> = Arc::new(RpcClient::new(child.writer()));
    let reader_rpc = rpc.clone();
    let reader = tokio::spawn(async move {
        while let Ok(Some(v)) = lines.next_value("codex probe").await {
            match classify(v) {
                Incoming::Response { id, result } => {
                    reader_rpc.resolve(&id, result);
                }
                Incoming::Request { id, method, .. } => {
                    let _ = reader_rpc
                        .respond_error(&id, METHOD_NOT_FOUND, &format!("Not handled: {method}"))
                        .await;
                }
                _ => {}
            }
        }
        reader_rpc.close();
    });

    let outcome = async {
        rpc.request("initialize", initialize_params(), REQUEST_WAIT)
            .await
            .map_err(|e| {
                format!(
                    "Codex is installed but its app server didn't answer ({}) It may be too old: \
                     update it with `npm install -g @openai/codex@latest`.",
                    e.sentence()
                )
            })?;
        let _ = rpc.notify("initialized", None).await;
        let account = rpc
            .request(
                "account/read",
                json!({ "refreshToken": false }),
                REQUEST_WAIT,
            )
            .await
            .map_err(|e| tracing::info!("codex: account/read: {}", e.sentence()))
            .ok();
        let mut models = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_MODEL_PAGES {
            let params = json!({ "cursor": cursor, "limit": 100, "includeHidden": false });
            match rpc.request("model/list", params, REQUEST_WAIT).await {
                Ok(page) => {
                    cursor = page
                        .get("nextCursor")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    models.push(page);
                    if cursor.is_none() {
                        break;
                    }
                }
                Err(e) => {
                    tracing::info!("codex: model/list: {}", e.sentence());
                    break;
                }
            }
        }
        Ok::<_, String>((account, models))
    }
    .await;
    reader.abort();
    outcome
}

/// The version from `codex --version` ("codex-cli 0.63.0" gives "0.63.0").
pub fn parse_version(stdout: &str) -> Option<String> {
    let line = stdout.lines().map(str::trim).find(|l| !l.is_empty())?;
    let last = line.split_whitespace().last()?;
    let v = last.trim_start_matches('v');
    if v.chars().next().is_some_and(|c| c.is_ascii_digit()) {
        Some(v.to_owned())
    } else {
        Some(line.to_owned())
    }
}

/// The sign-in state from an `account/read` answer.
pub fn parse_account(result: &Value) -> AuthState {
    let account = result.get("account").filter(|a| !a.is_null());
    let requires = result
        .get("requiresOpenaiAuth")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let Some(account) = account else {
        return AuthState {
            status: if requires {
                AuthStatus::SignedOut
            } else {
                AuthStatus::SignedIn
            },
            account: None,
            plan: None,
            method: None,
        };
    };
    let text = |k: &str| {
        account
            .get(k)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    match account.get("type").and_then(Value::as_str).unwrap_or("") {
        "apiKey" => AuthState {
            status: AuthStatus::SignedIn,
            account: None,
            plan: Some("API key".into()),
            method: Some("api_key".into()),
        },
        "chatgpt" => AuthState {
            status: AuthStatus::SignedIn,
            account: text("email").or_else(|| text("workspaceName")),
            plan: text("planType").map(|p| plan_name(&p)),
            method: Some("subscription".into()),
        },
        "amazonBedrock" => AuthState {
            status: AuthStatus::SignedIn,
            account: None,
            plan: Some("Amazon Bedrock".into()),
            method: None,
        },
        "gcp" => AuthState {
            status: AuthStatus::SignedIn,
            account: None,
            plan: Some("Google Cloud".into()),
            method: None,
        },
        _ => AuthState {
            status: AuthStatus::SignedIn,
            account: text("email"),
            plan: None,
            method: None,
        },
    }
}

/// "plus" gives "Plus", "self_serve_business_prolite" gives "Self Serve Business Prolite".
fn plan_name(plan: &str) -> String {
    plan.split('_')
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut c = w.chars();
            match c.next() {
                Some(f) => f.to_uppercase().chain(c).collect::<String>(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The models from the pages of `model/list` answers, hidden ones left out.
pub fn parse_models(pages: &[Value]) -> Vec<ModelInfo> {
    let mut out: Vec<ModelInfo> = Vec::new();
    for page in pages {
        let Some(data) = page.get("data").and_then(Value::as_array) else {
            continue;
        };
        for m in data {
            if m.get("hidden").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            let slug = m
                .get("model")
                .or_else(|| m.get("id"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            let Some(slug) = slug else {
                continue;
            };
            if out.iter().any(|x| x.id == slug) {
                continue;
            }
            let mut efforts = Vec::new();
            for e in m
                .get("supportedReasoningEfforts")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let name = e
                    .get("reasoningEffort")
                    .or(Some(e))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if let Some(effort) = effort_from_name(name) {
                    if !efforts.contains(&effort) {
                        efforts.push(effort);
                    }
                }
            }
            let default_effort = m
                .get("defaultReasoningEffort")
                .and_then(Value::as_str)
                .and_then(effort_from_name)
                .filter(|e| efforts.is_empty() || efforts.contains(e));
            let images = m
                .get("inputModalities")
                .and_then(Value::as_array)
                .map(|ms| ms.iter().any(|x| x.as_str() == Some("image")))
                .unwrap_or(true);
            out.push(ModelInfo {
                id: slug.to_owned(),
                name: m
                    .get("displayName")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(slug)
                    .to_owned(),
                description: m
                    .get("description")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned),
                is_default: m.get("isDefault").and_then(Value::as_bool).unwrap_or(false),
                efforts,
                default_effort,
                images,
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use pp_protocol::Effort;

    #[test]
    fn versions() {
        assert_eq!(
            parse_version("codex-cli 0.63.0\n").as_deref(),
            Some("0.63.0")
        );
        assert_eq!(parse_version("\n  codex v1.2.3").as_deref(), Some("1.2.3"));
        assert_eq!(parse_version("weird").as_deref(), Some("weird"));
        assert_eq!(parse_version("  \n"), None);
    }

    #[test]
    fn accounts() {
        let chatgpt = parse_account(&json!({"account": {"type": "chatgpt",
            "email": "user@example.com", "planType": "pro"}, "requiresOpenaiAuth": true}));
        assert_eq!(chatgpt.status, AuthStatus::SignedIn);
        assert_eq!(chatgpt.account.as_deref(), Some("user@example.com"));
        assert_eq!(chatgpt.plan.as_deref(), Some("Pro"));
        assert_eq!(chatgpt.method.as_deref(), Some("subscription"));

        let key =
            parse_account(&json!({"account": {"type": "apiKey"}, "requiresOpenaiAuth": true}));
        assert_eq!(key.method.as_deref(), Some("api_key"));
        assert_eq!(key.plan.as_deref(), Some("API key"));

        let out = parse_account(&json!({"account": null, "requiresOpenaiAuth": true}));
        assert_eq!(out.status, AuthStatus::SignedOut);

        let no_auth_needed = parse_account(&json!({"account": null, "requiresOpenaiAuth": false}));
        assert_eq!(no_auth_needed.status, AuthStatus::SignedIn);

        let bedrock = parse_account(
            &json!({"account": {"type": "amazonBedrock"}, "requiresOpenaiAuth": false}),
        );
        assert_eq!(bedrock.plan.as_deref(), Some("Amazon Bedrock"));
        assert_eq!(bedrock.method, None);

        assert_eq!(
            plan_name("self_serve_business_prolite"),
            "Self Serve Business Prolite"
        );
    }

    #[test]
    fn models() {
        let page = json!({"data": [
            {"id": "gpt-a", "model": "gpt-a", "displayName": "GPT A", "description": "Fast.",
             "hidden": false, "isDefault": true, "defaultReasoningEffort": "medium",
             "supportedReasoningEfforts": [
                {"reasoningEffort": "low", "description": "l"},
                {"reasoningEffort": "medium", "description": "m"},
                {"reasoningEffort": "xhigh", "description": "x"},
                {"reasoningEffort": "ultra", "description": "u"}],
             "inputModalities": ["text", "image"]},
            {"id": "secret", "model": "secret", "displayName": "S", "description": "",
             "hidden": true, "isDefault": false, "defaultReasoningEffort": "low",
             "supportedReasoningEfforts": []},
            {"id": "gpt-b", "model": "gpt-b", "displayName": "", "description": "",
             "hidden": false, "isDefault": false, "defaultReasoningEffort": "none",
             "supportedReasoningEfforts": [], "inputModalities": ["text"]}
        ], "nextCursor": null});
        let ms = parse_models(&[page]);
        assert_eq!(ms.len(), 2);
        assert_eq!(ms[0].id, "gpt-a");
        assert_eq!(ms[0].name, "GPT A");
        assert!(ms[0].is_default);
        assert_eq!(
            ms[0].efforts,
            vec![Effort::Low, Effort::Medium, Effort::XHigh]
        );
        assert_eq!(ms[0].default_effort, Some(Effort::Medium));
        assert!(ms[0].images);
        assert_eq!(ms[1].name, "gpt-b");
        assert_eq!(ms[1].default_effort, None);
        assert!(!ms[1].images);
        assert!(parse_models(&[json!({"oops": 1}), json!(3)]).is_empty());
    }

    #[tokio::test]
    async fn a_missing_program_is_not_installed_with_hints() {
        let info = probe(None).await;
        assert!(!info.installed);
        assert_eq!(info.id, "codex");
        assert_eq!(
            info.install_hint.unwrap().command.as_deref(),
            Some("npm install -g @openai/codex")
        );
        assert_eq!(
            info.sign_in_hint.unwrap().command.as_deref(),
            Some("codex login")
        );
    }
}
