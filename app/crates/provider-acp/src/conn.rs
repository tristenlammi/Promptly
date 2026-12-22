//! Starting an agent program in ACP mode and saying hello (`initialize`). Shared by
//! `probe` and by a session.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use pp_provider::process::{Child, SpawnOptions};
use pp_provider::ProviderError;
use serde_json::Value;
use tokio::process::ChildStdin;
use tokio::sync::mpsc;

use crate::agents::AcpAgent;
use crate::jsonrpc::{read_incoming, CallError, Incoming, Rpc, INCOMING_QUEUE};
use crate::wire::{
    ClientAuthCapabilities, ClientCapabilities, FileSystemCapabilities, Implementation,
    InitializeRequest, InitializeResponse, PROTOCOL_VERSION,
};

/// How much of the end of standard error goes into a message about a program that died.
const STDERR_IN_MESSAGE: usize = 600;

/// A started agent program and the JSON-RPC connection to it. Reading is the owner's job:
/// `incoming` carries every message in order.
pub(crate) struct Connection {
    pub child: Arc<Child>,
    pub rpc: Arc<Rpc<ChildStdin>>,
    pub incoming: mpsc::Receiver<Incoming>,
}

/// Start `program` with the agent's ACP arguments in `cwd`. No environment is added: the
/// program uses its own sign-in, and no key is set or forwarded.
pub(crate) fn connect(
    agent: &AcpAgent,
    program: &Path,
    cwd: &Path,
) -> Result<Connection, ProviderError> {
    let opts = SpawnOptions::new(program)
        .args(agent.args.iter().copied())
        .cwd(cwd);
    let child = Child::spawn(opts).map_err(|e| ProviderError::Failed(e.to_string()))?;
    let Some(lines) = child.take_json_lines() else {
        child.kill();
        return Err(ProviderError::Failed(format!(
            "Couldn't read what {} writes.",
            agent.name
        )));
    };
    let rpc = Arc::new(Rpc::new(child.writer()));
    let (tx, incoming) = mpsc::channel(INCOMING_QUEUE);
    let what = agent.id.to_owned();
    tokio::spawn(async move { read_incoming(lines, tx, &what).await });
    Ok(Connection {
        child: Arc::new(child),
        rpc,
        incoming,
    })
}

/// What this client says about itself in `initialize`: no file system and no terminal
/// unless the agent's `client_fs` switch asks for the file system, no terminal sign-in.
pub(crate) fn initialize_params(agent: &AcpAgent) -> Value {
    let req = InitializeRequest {
        protocol_version: PROTOCOL_VERSION,
        client_capabilities: ClientCapabilities {
            fs: FileSystemCapabilities {
                read_text_file: agent.client_fs,
                write_text_file: agent.client_fs,
            },
            terminal: false,
            auth: ClientAuthCapabilities { terminal: false },
        },
        client_info: Implementation {
            name: "promptly-projects".into(),
            title: Some("Promptly Projects".into()),
            version: env!("CARGO_PKG_VERSION").into(),
        },
    };
    serde_json::to_value(req).unwrap_or(Value::Null)
}

/// `initialize`, with a time limit. The error is a sentence.
pub(crate) async fn initialize(
    rpc: &Rpc<ChildStdin>,
    agent: &AcpAgent,
    limit: Duration,
) -> Result<InitializeResponse, String> {
    let v = rpc
        .call("initialize", initialize_params(agent), Some(limit))
        .await
        .map_err(|e| match e {
            CallError::TimedOut { seconds, .. } => format!(
                "{} did not answer in ACP mode within {seconds} seconds. It may be too old to speak the Agent Client Protocol; try updating it.",
                agent.name
            ),
            CallError::Closed => format!(
                "{} stopped as soon as it started in ACP mode. It may be too old to speak the Agent Client Protocol; try updating it.",
                agent.name
            ),
            other => other.sentence(agent.name),
        })?;
    let resp: InitializeResponse = serde_json::from_value(v).unwrap_or_default();
    match resp.protocol_version {
        Some(PROTOCOL_VERSION) => Ok(resp),
        Some(other) => Err(format!(
            "{} speaks version {other} of the Agent Client Protocol, and this app speaks version {PROTOCOL_VERSION}.",
            agent.name
        )),
        None => Err(format!(
            "{} answered without saying which version of the Agent Client Protocol it speaks.",
            agent.name
        )),
    }
}

/// A sentence about a program that ended on its own, with the useful end of its standard
/// error.
pub(crate) async fn death_message(child: &Child, name: &str) -> String {
    let status = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
    child.settle_stderr(Duration::from_secs(1)).await;
    let tail = stderr_end(&child.stderr_tail());
    let how = match status {
        Ok(Ok(s)) => match s.code() {
            Some(0) => format!("{name} stopped."),
            Some(code) => format!("{name} stopped unexpectedly (exit code {code})."),
            None => format!("{name} was stopped by the system."),
        },
        _ => format!("{name} stopped answering."),
    };
    if tail.is_empty() {
        how
    } else {
        format!("{how} It said: {tail}")
    }
}

/// The last few hundred characters of standard error, trimmed, on one line.
pub(crate) fn stderr_end(tail: &str) -> String {
    let trimmed = tail.trim();
    let count = trimmed.chars().count();
    let end: String = if count > STDERR_IN_MESSAGE {
        let skip = count - STDERR_IN_MESSAGE;
        format!("…{}", trimmed.chars().skip(skip).collect::<String>())
    } else {
        trimmed.to_owned()
    };
    end.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_client_advertises_no_file_system_or_terminal_by_default() {
        let agent = AcpAgent::new("x", "X", "x", &["--acp"]);
        let p = initialize_params(&agent);
        assert_eq!(p["protocolVersion"], 1);
        assert_eq!(p["clientCapabilities"]["fs"]["readTextFile"], false);
        assert_eq!(p["clientCapabilities"]["fs"]["writeTextFile"], false);
        assert_eq!(p["clientCapabilities"]["terminal"], false);
        assert_eq!(p["clientCapabilities"]["auth"]["terminal"], false);
        assert!(p["clientInfo"]["name"].is_string());
        let fs_agent = AcpAgent {
            client_fs: true,
            ..agent
        };
        assert_eq!(
            initialize_params(&fs_agent)["clientCapabilities"]["fs"]["readTextFile"],
            true
        );
    }

    #[test]
    fn stderr_is_cut_to_its_end_on_one_line() {
        let long = format!("{}\nfatal: boom\n", "x".repeat(5000));
        let end = stderr_end(&long);
        assert!(end.ends_with("fatal: boom"));
        assert!(end.chars().count() <= STDERR_IN_MESSAGE + 2);
        assert_eq!(stderr_end("  \n"), "");
    }
}
