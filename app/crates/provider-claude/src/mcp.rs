//! Claude Code's MCP servers, through `claude mcp`.
//!
//! Nothing here reads or writes Claude Code's configuration: the program lists, adds and
//! removes its own servers, so they are the ones it will use, in this app and in a terminal
//! alike. What a server is given to sign in with (an environment variable, a header) goes to
//! the program on its standard input, never on a command line, and is kept nowhere here;
//! `claude mcp get`, which prints those values back, is never called.
//!
//! Checked against Claude Code 2.1.332: the lines of `claude mcp list`, the words
//! `add-json` and `remove` answer with, and that `remove` exits 0 for a name it does not know.

use std::path::Path;
use std::time::Duration;

use pp_protocol::api::mcp::{McpOrigin, McpScope, McpServer, McpServerSpec, McpStatus};
use pp_provider::process::{run_capture_with, run_capture_with_json, Captured, SpawnOptions};
use pp_provider::ProviderError;
use serde_json::json;

/// `claude mcp list` checks every server before it answers.
const LIST_WAIT: Duration = Duration::from_secs(60);
const CHANGE_WAIT: Duration = Duration::from_secs(30);
/// The most of the program's own words shown for an error.
const SAID_LIMIT: usize = 400;

fn opts(program: &Path, cwd: &Path, args: &[&str]) -> SpawnOptions {
    crate::env::without_parent_session(
        SpawnOptions::new(program)
            .args(args.iter().copied())
            .cwd(cwd),
    )
}

fn failed(what: &str, e: impl std::fmt::Display) -> ProviderError {
    ProviderError::Failed(format!("{what}: {e}"))
}

/// What the program said, short enough to show, when it is worth showing.
fn said(c: &Captured) -> String {
    let text = if c.stdout.trim().is_empty() {
        c.stderr.trim()
    } else {
        c.stdout.trim()
    };
    crate::text::short(text.lines().next().unwrap_or(""), SAID_LIMIT)
}

/// One line of `claude mcp list`: `name: target (TRANSPORT) - status`.
pub fn parse_line(line: &str) -> Option<McpServer> {
    let line = line.trim();
    let (left, status_text) = line.rsplit_once(" - ")?;
    // "Not configured" is marked with a dash of its own: `name:  (HTTP) - - Not configured`.
    let left = left.strip_suffix(" -").unwrap_or(left);
    let (name, rest) = left.split_once(": ").or_else(|| {
        // A server with nothing after its name: `name:  (HTTP)`.
        left.split_once(':')
    })?;
    let name = name.trim();
    if name.is_empty() {
        return None;
    }
    let rest = rest.trim();
    let (target, transport) = match rest.rsplit_once(" (") {
        Some((t, kind)) if kind.ends_with(')') && kind.len() <= 12 => (
            t.trim(),
            Some(kind.trim_end_matches(')').to_ascii_lowercase()),
        ),
        _ if rest.starts_with('(') && rest.ends_with(')') => (
            "",
            Some(
                rest.trim_matches(|c| c == '(' || c == ')')
                    .to_ascii_lowercase(),
            ),
        ),
        _ => (rest, None),
    };
    let transport = transport.or_else(|| {
        (!target.is_empty() && !target.starts_with("http://") && !target.starts_with("https://"))
            .then(|| "stdio".to_owned())
    });
    let words = status_text
        .trim_start_matches(|c: char| !c.is_alphanumeric())
        .trim();
    let lower = words.to_ascii_lowercase();
    let status = if lower.starts_with("connected") {
        McpStatus::Connected
    } else if lower.contains("authentication") || lower.contains("sign") {
        McpStatus::NeedsSignIn
    } else if lower.contains("pending") {
        McpStatus::Pending
    } else if lower.contains("not configured") {
        McpStatus::NotConfigured
    } else if lower.contains("fail") || lower.contains("error") {
        McpStatus::Failed
    } else {
        McpStatus::Unknown
    };
    let origin = if name.starts_with("plugin:") {
        McpOrigin::Plugin
    } else if name.starts_with("claude.ai ") {
        McpOrigin::Account
    } else {
        McpOrigin::Own
    };
    Some(McpServer {
        name: name.to_owned(),
        target: target.to_owned(),
        transport,
        status,
        status_text: words.to_owned(),
        origin,
    })
}

pub fn parse_list(out: &str) -> Vec<McpServer> {
    out.lines().filter_map(parse_line).collect()
}

pub async fn list(program: &Path, cwd: &Path) -> Result<Vec<McpServer>, ProviderError> {
    let c = run_capture_with(opts(program, cwd, &["mcp", "list"]), LIST_WAIT)
        .await
        .map_err(|e| failed("Claude Code could not list its MCP servers", e))?;
    if !c.success() {
        return Err(failed(
            "Claude Code could not list its MCP servers",
            said(&c),
        ));
    }
    Ok(parse_list(&c.stdout))
}

/// A name Claude Code takes for a server, and that cannot be mistaken for an option.
pub fn name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && !name.starts_with('-')
}

fn scope_word(scope: McpScope) -> &'static str {
    match scope {
        McpScope::Local => "local",
        McpScope::Project => "project",
        McpScope::User => "user",
    }
}

/// The server as Claude Code's `add-json` wants it.
pub fn spec_json(server: &McpServerSpec) -> Result<serde_json::Value, ProviderError> {
    let bad = |m: &str| Err(ProviderError::Failed(m.to_owned()));
    let address = |url: &str| url.starts_with("http://") || url.starts_with("https://");
    match server {
        McpServerSpec::Stdio { command, args, env } => {
            if command.trim().is_empty() {
                return bad("A server needs a command to run.");
            }
            Ok(json!({"type": "stdio", "command": command.trim(), "args": args, "env": env}))
        }
        McpServerSpec::Http { url, headers } => {
            if !address(url.trim()) {
                return bad("A server's address starts with http:// or https://.");
            }
            Ok(json!({"type": "http", "url": url.trim(), "headers": headers}))
        }
        McpServerSpec::Sse { url, headers } => {
            if !address(url.trim()) {
                return bad("A server's address starts with http:// or https://.");
            }
            Ok(json!({"type": "sse", "url": url.trim(), "headers": headers}))
        }
    }
}

pub async fn add(
    program: &Path,
    cwd: &Path,
    scope: McpScope,
    name: &str,
    server: &McpServerSpec,
) -> Result<(), ProviderError> {
    if !name_ok(name) {
        return Err(ProviderError::Failed(
            "A server's name is letters, digits, - and _, at most 64 of them.".into(),
        ));
    }
    let spec = spec_json(server)?;
    let args = ["mcp", "add-json", "--scope", scope_word(scope), name, "-"];
    let c = run_capture_with_json(opts(program, cwd, &args), &spec, CHANGE_WAIT)
        .await
        .map_err(|e| failed("Claude Code could not add the server", e))?;
    if c.success() && c.stdout.contains("Added") {
        return Ok(());
    }
    // Its own words say why (the name is taken, the address is not one); they name the
    // server, never what it signs in with.
    Err(failed("Claude Code did not add the server", said(&c)))
}

pub async fn remove(program: &Path, cwd: &Path, name: &str) -> Result<(), ProviderError> {
    if name.is_empty()
        || name.len() > 200
        || name.starts_with('-')
        || name.chars().any(char::is_control)
    {
        return Err(ProviderError::Failed("That is not a server's name.".into()));
    }
    let c = run_capture_with(opts(program, cwd, &["mcp", "remove", name]), CHANGE_WAIT)
        .await
        .map_err(|e| failed("Claude Code could not remove the server", e))?;
    // It exits 0 for a name it does not know, and says so.
    if !c.success()
        || c.stdout.contains("No MCP server named")
        || c.stderr.contains("No MCP server named")
    {
        return Err(failed("Claude Code did not remove the server", said(&c)));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The lines are Claude Code 2.1.332's own.
    #[test]
    fn the_list_is_read_line_by_line() {
        let out = "Checking MCP server health…\n\n\
            claude.ai Gmail: https://gmailmcp.googleapis.com/mcp/v1 - ✔ Connected\n\
            plugin:engineering:slack: https://mcp.slack.com/mcp (HTTP) - ! Needs authentication\n\
            plugin:engineering:gmail:  (HTTP) - - Not configured\n\
            lucky: node tools/lucky-mcp.cjs - ✔ Connected\n\
            dashes: node a.js --sep \" - \" x - ✘ Failed to connect\n\
            docs: https://example.test/mcp (SSE) - ⏸ Pending approval\n";
        let got = parse_list(out);
        let row = |i: usize| {
            let s = &got[i];
            (
                s.name.as_str(),
                s.target.as_str(),
                s.transport.as_deref(),
                s.status,
                s.origin,
            )
        };
        assert_eq!(got.len(), 6);
        assert_eq!(
            row(0),
            (
                "claude.ai Gmail",
                "https://gmailmcp.googleapis.com/mcp/v1",
                None,
                McpStatus::Connected,
                McpOrigin::Account
            )
        );
        assert_eq!(
            row(1),
            (
                "plugin:engineering:slack",
                "https://mcp.slack.com/mcp",
                Some("http"),
                McpStatus::NeedsSignIn,
                McpOrigin::Plugin
            )
        );
        assert_eq!(got[1].status_text, "Needs authentication");
        assert_eq!(
            row(2),
            (
                "plugin:engineering:gmail",
                "",
                Some("http"),
                McpStatus::NotConfigured,
                McpOrigin::Plugin
            )
        );
        assert_eq!(
            row(3),
            (
                "lucky",
                "node tools/lucky-mcp.cjs",
                Some("stdio"),
                McpStatus::Connected,
                McpOrigin::Own
            )
        );
        assert_eq!(
            row(4),
            (
                "dashes",
                "node a.js --sep \" - \" x",
                Some("stdio"),
                McpStatus::Failed,
                McpOrigin::Own
            )
        );
        assert_eq!(
            row(5),
            (
                "docs",
                "https://example.test/mcp",
                Some("sse"),
                McpStatus::Pending,
                McpOrigin::Own
            )
        );
    }

    #[test]
    fn a_name_cannot_be_an_option_and_a_server_is_written_as_the_program_wants() {
        for good in ["lucky", "my_server-2"] {
            assert!(name_ok(good), "{good}");
        }
        for bad in [
            "",
            "-s",
            "--scope",
            "has space",
            "dot.name",
            "a;b",
            &"x".repeat(65),
        ] {
            assert!(!name_ok(bad), "{bad}");
        }
        let stdio = McpServerSpec::Stdio {
            command: " node ".into(),
            args: vec!["server.js".into()],
            env: [("KEY".to_owned(), "v".to_owned())].into(),
        };
        assert_eq!(
            spec_json(&stdio).unwrap(),
            json!({"type": "stdio", "command": "node", "args": ["server.js"], "env": {"KEY": "v"}})
        );
        let http = McpServerSpec::Http {
            url: "https://example.test/mcp".into(),
            headers: Default::default(),
        };
        assert_eq!(
            spec_json(&http).unwrap(),
            json!({"type": "http", "url": "https://example.test/mcp", "headers": {}})
        );
        let not_an_address = McpServerSpec::Sse {
            url: "file:///etc/passwd".into(),
            headers: Default::default(),
        };
        assert!(spec_json(&not_an_address).is_err());
        let no_command = McpServerSpec::Stdio {
            command: "  ".into(),
            args: vec![],
            env: Default::default(),
        };
        assert!(spec_json(&no_command).is_err());
    }
}
