//! What of this app's environment a `claude` it starts must not inherit.
//!
//! When the app itself was started from inside a Claude Code session (a developer running
//! the engine from a terminal Claude Code opened, the desktop app's own agent, an SDK host),
//! that session's variables are in our environment. Passed on, they tell the new `claude`
//! that it is nested in, or hosted by, a session that does not exist: `CLAUDECODE=1` makes it
//! behave as a nested session, `CLAUDE_CODE_SIMPLE` puts it in the stripped-down `--bare`
//! mode, `CLAUDE_CODE_ENTRYPOINT` and the `CLAUDE_CODE_HOST_*` / `CLAUDE_AGENT_SDK_*` family
//! make it talk to a host that is not there. The official Agent SDK removes `CLAUDECODE` for
//! the same reason.
//!
//! Every name below was checked to be read by Claude Code 2.1.332 (it appears in the
//! program), and each one describes the session that started us, not the person's setup.
//!
//! Kept, on purpose: everything that is the person's own configuration, among them
//! `ANTHROPIC_*` (`ANTHROPIC_API_KEY` included: the person may rely on it, and `probe`
//! reports `auth.method = "api_key"` so the app can say so), `CLAUDE_CONFIG_DIR`,
//! `CLAUDE_CODE_USE_BEDROCK` / `_VERTEX`, `CLAUDE_CODE_GIT_BASH_PATH`,
//! `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, `CLAUDE_CODE_OAUTH_TOKEN`, the proxy variables, and any
//! `CLAUDE_CODE_*` not named here. When a name could be either, it is kept.

use pp_provider::process::SpawnOptions;

/// Exact names that describe the parent session.
pub const PARENT_SESSION_VARS: &[&str] = &[
    "CLAUDECODE",
    "AI_AGENT",
    "CLAUDE_PID",
    "CLAUDE_EFFORT",
    "CLAUDE_SESSION_ID",
    "CLAUDE_SESSION_SURFACE",
    "CLAUDE_PREVIEW_CLASSIFIER_FLOOR",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SIMPLE",
    "CLAUDE_CODE_EXECPATH",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_SESSION_KIND",
    "CLAUDE_CODE_SESSION_NAME",
    "CLAUDE_CODE_SESSION_ORIGIN",
    "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
    "CLAUDE_CODE_SESSION_CREATED_AT_MS",
    "CLAUDE_CODE_SESSION_BEGAN_AS_COPY",
    "CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS",
    "CLAUDE_CODE_PROJECTS_SESSION",
    "CLAUDE_CODE_CLOUD_SESSION_ID",
    "CLAUDE_CODE_TMUX_SESSION",
    "CLAUDE_CODE_TASK_LIST_ID",
    "CLAUDE_CODE_ACCOUNT_UUID",
    "CLAUDE_CODE_ORGANIZATION_UUID",
    "CLAUDE_CODE_USER_EMAIL",
    "CLAUDE_CODE_DESKTOP_APP_VERSION",
    "CLAUDE_CODE_HOSTED_DESKTOP",
    "CLAUDE_CODE_SSE_PORT",
    "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING",
    "CLAUDE_CODE_ENABLE_ASK_USER_QUESTION_TOOL",
    "CLAUDE_CODE_EAGER_FLUSH",
    "CLAUDE_CODE_REPORT_FINDINGS",
    "CLAUDE_CODE_STARTUP_FAILURE_RESULTS",
    "CLAUDE_CODE_TERMINAL_MCP_TOOLS",
    "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
    "CLAUDE_CODE_FLEETVIEW_SIMPLE",
    "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
    "CLAUDE_CODE_AUTOUPDATER_DISABLED_BY_HOST",
];

/// Families of names that only a host or a parent session sets.
pub const PARENT_SESSION_PREFIXES: &[&str] = &[
    "CLAUDE_CODE_HOST_",
    "CLAUDE_CODE_BRIDGE_",
    "CLAUDE_CODE_CHILD_",
    "CLAUDE_CODE_MESSAGING_",
    "CLAUDE_CODE_REMOTE",
    "CLAUDE_CODE_SDK_",
    "CLAUDE_CODE_EMIT_",
    "CLAUDE_CODE_USER_DELEGATED_SESSION",
    "CLAUDE_CODE_COORDINATOR_",
    "CLAUDE_AGENT_SDK_",
    "CLAUDE_BRIDGE_",
    "CLAUDE_BG_",
    "CLAUDE_RUNNER_",
];

/// `opts` with the parent session's variables taken out.
pub fn without_parent_session(mut opts: SpawnOptions) -> SpawnOptions {
    for name in PARENT_SESSION_VARS {
        opts = opts.env_remove(*name);
    }
    for prefix in PARENT_SESSION_PREFIXES {
        opts = opts.env_remove_prefix(*prefix);
    }
    opts
}

/// `opts` for a conversation that is not about this computer: the person's own notes for
/// Claude Code (`CLAUDE.md` files, what it remembered) are left out. Both names are read by
/// Claude Code 2.1.332.
pub fn without_notes(opts: SpawnOptions) -> SpawnOptions {
    opts.env("CLAUDE_CODE_DISABLE_CLAUDE_MDS", "1")
        .env("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1")
}

/// How long Claude Code has what it sent remembered (2.1.242 and later).
const REMEMBER: &str = "CLAUDE_CODE_PROMPT_CACHE_TTL";

/// `opts` for a helper, which works through its task without a pause and is then done.
/// Remembering for five minutes costs less to write than for an hour, and is renewed with
/// every step. What the person chose themself stays.
pub fn for_helper(opts: SpawnOptions, without_connectors: bool) -> SpawnOptions {
    let opts = if std::env::var_os(REMEMBER).is_none() {
        opts.env(REMEMBER, "5m")
    } else {
        opts
    };
    if without_connectors {
        opts.env("ENABLE_CLAUDEAI_MCP_SERVERS", "false")
    } else {
        opts
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    #[test]
    fn the_parent_session_is_removed_and_the_persons_setup_is_kept() {
        let opts = without_parent_session(SpawnOptions::new("claude"));
        let inherited = [
            // A parent Claude Code session (names seen in a real one).
            "CLAUDECODE",
            "CLAUDE_CODE_ENTRYPOINT",
            "CLAUDE_CODE_SIMPLE",
            "CLAUDE_CODE_SESSION_ID",
            "CLAUDE_CODE_HOST_SESSION_ID",
            "CLAUDE_CODE_MESSAGING_SOCKET",
            "CLAUDE_CODE_MESSAGING_TOKEN",
            "CLAUDE_CODE_CHILD_SESSION",
            "CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH",
            "CLAUDE_AGENT_SDK_VERSION",
            "CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES",
            "CLAUDE_PID",
            // The person's own.
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_BASE_URL",
            "CLAUDE_CONFIG_DIR",
            "CLAUDE_CODE_USE_BEDROCK",
            "CLAUDE_CODE_GIT_BASH_PATH",
            "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
            "CLAUDE_CODE_OAUTH_TOKEN",
            "HTTPS_PROXY",
            "NO_PROXY",
            "PATH",
        ];
        let gone = opts.removed_from(inherited);
        let gone: Vec<String> = gone
            .into_iter()
            .map(|k: OsString| k.to_string_lossy().into_owned())
            .collect();
        assert_eq!(gone, inherited[..12].to_vec());
    }
}
