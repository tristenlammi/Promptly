//! Whether an installed agent is out of date, and bringing it up to date.
//!
//! The newest version is read from the public npm package list, which every one of these
//! agents is published to with the same version numbers as its other installers. The question
//! names the package and nothing else. Only the agents that are installed are asked about.
//! Updating is the agent's own business: its own update command is run, or npm when that is
//! what installed it.

use std::path::{Path, PathBuf};
use std::time::Duration;

use pp_provider::process::{find_program, run_capture_with, SpawnOptions};
use serde_json::Value;

/// Where packages say which versions they have.
pub const PACKAGE_LIST: &str = "https://registry.npmjs.org";
/// How long an answer holds.
pub const ASK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// When to try again after no answer (offline, say).
pub const ASK_AGAIN: Duration = Duration::from_secs(60 * 60);
/// How old an answer may be when the person asks to look again.
pub const ASK_NOW: Duration = Duration::from_secs(60);
/// An update downloads a few hundred megabytes.
const UPDATE_LIMIT: Duration = Duration::from_secs(10 * 60);

/// The package an agent is published as.
pub fn package(id: &str) -> Option<&'static str> {
    Some(match id {
        "claude" => "@anthropic-ai/claude-code",
        "codex" => "@openai/codex",
        "opencode" => "opencode-ai",
        "copilot" => "@github/copilot",
        "qwen" => "@qwen-code/qwen-code",
        _ => return None,
    })
}

/// The numbers of a finished release in what a program says of itself ("2.1.332 (Claude
/// Code)", "codex-cli 0.179.0"). `None` for anything else, a preview release included.
pub fn numbers(text: &str) -> Option<[u64; 3]> {
    let word = text
        .split_whitespace()
        .map(|w| w.trim_start_matches('v'))
        .find(|w| w.starts_with(|c: char| c.is_ascii_digit()) && w.contains('.'))?;
    let mut parts = word.split('.');
    let mut next = || parts.next()?.parse::<u64>().ok();
    let found = [next()?, next()?, next()?];
    parts.next().is_none().then_some(found)
}

/// Which list of releases the agent follows. Claude Code can be set to the slower one, and its
/// own update command then goes no further than that.
fn channel(id: &str) -> &'static str {
    let set = || {
        let dir = std::env::var_os("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .or_else(|| {
                let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
                Some(PathBuf::from(std::env::var_os(home)?).join(".claude"))
            })?;
        let text = std::fs::read_to_string(dir.join("settings.json")).ok()?;
        let settings: Value = serde_json::from_str(&text).ok()?;
        Some(settings.get("autoUpdatesChannel")?.as_str()? == "stable")
    };
    if id == "claude" && set() == Some(true) {
        "stable"
    } else {
        "latest"
    }
}

/// Ask for the newest version of an agent.
pub async fn ask(list: &str, id: &str) -> Option<String> {
    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .user_agent(concat!("PromptlyProjects/", env!("CARGO_PKG_VERSION")))
        .build()
        .ok()?;
    let url = format!(
        "{list}/-/package/{}/dist-tags",
        package(id)?.replace('/', "%2f")
    );
    let mut answer = http.get(url).send().await.ok()?;
    if !answer.status().is_success() {
        return None;
    }
    let mut read = Vec::new();
    while let Some(chunk) = answer.chunk().await.ok()? {
        read.extend_from_slice(&chunk);
        if read.len() > 256 * 1024 {
            return None;
        }
    }
    let tags: Value = serde_json::from_slice(&read).ok()?;
    let version = tags.get(channel(id))?.as_str()?;
    // Only numbers and dots are ever shown or compared.
    numbers(version).map(|[a, b, c]| format!("{a}.{b}.{c}"))
}

/// How an agent is brought up to date.
#[derive(Debug, PartialEq)]
pub enum Way {
    /// Its own update command.
    Own,
    /// npm installed it.
    Npm(PathBuf),
}

/// `None` when the app cannot tell how it was installed: the person then does it their way.
pub fn way(id: &str, program: &Path) -> Option<Way> {
    if id == "claude" {
        return Some(Way::Own);
    }
    from_npm(program, package(id)?)
        .then(|| find_program("npm"))
        .flatten()
        .map(Way::Npm)
}

/// npm puts a small script beside its `node_modules` on Windows, and elsewhere a link into it.
fn from_npm(program: &Path, package: &str) -> bool {
    let beside = program
        .parent()
        .is_some_and(|dir| dir.join("node_modules").join(package).is_dir());
    beside
        || std::fs::canonicalize(program)
            .is_ok_and(|real| real.components().any(|c| c.as_os_str() == "node_modules"))
}

/// Run the update. The last line of what it said, or why it did not work.
pub async fn run(id: &str, program: &Path) -> Result<String, String> {
    let nowhere = std::env::temp_dir();
    let opts = match (way(id, program), package(id)) {
        (Some(Way::Own), _) => pp_provider_claude::env::without_parent_session(
            SpawnOptions::new(program).args(["update"]).cwd(nowhere),
        ),
        (Some(Way::Npm(npm)), Some(package)) => SpawnOptions::new(npm)
            .args([
                "install".to_owned(),
                "-g".to_owned(),
                format!("{package}@latest"),
            ])
            .cwd(nowhere),
        _ => return Err("Update it the way you installed it.".into()),
    };
    let out = run_capture_with(opts, UPDATE_LIMIT)
        .await
        .map_err(|e| e.to_string())?;
    let last = |s: &str| {
        s.lines()
            .rev()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .map(|l| l.chars().take(300).collect::<String>())
    };
    if out.success() {
        Ok(last(&out.stdout).unwrap_or_default())
    } else {
        Err(last(&out.stderr)
            .or_else(|| last(&out.stdout))
            .unwrap_or_else(|| "It ended without saying why.".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_read_from_what_programs_say() {
        assert_eq!(numbers("2.1.332 (Claude Code)"), Some([2, 1, 332]));
        assert_eq!(numbers("codex-cli 0.179.0"), Some([0, 179, 0]));
        assert_eq!(numbers("v1.19.6"), Some([1, 19, 6]));
        assert!(numbers("2.1.99") < numbers("2.1.100"));
        for none in ["", "Claude Code", "0.180.0-alpha.2", "1.2", "1.2.3.4"] {
            assert_eq!(numbers(none), None, "{none}");
        }
    }

    #[test]
    fn npm_is_used_only_for_what_npm_installed() {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("codex.cmd");
        std::fs::write(&program, "").unwrap();
        assert!(!from_npm(&program, "@openai/codex"));
        assert_eq!(way("codex", &program), None);
        std::fs::create_dir_all(dir.path().join("node_modules/@openai/codex")).unwrap();
        assert!(from_npm(&program, "@openai/codex"));
        assert_eq!(way("claude", &program), Some(Way::Own));
        assert_eq!(way("antigravity", &program), None);
    }
}
