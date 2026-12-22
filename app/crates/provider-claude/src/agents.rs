//! Claude Code's helper agents (sub-agents): one Markdown file each, under `.claude/agents/`
//! in a project or in the person's own Claude Code folder.
//!
//! Claude Code has no command that lists, makes or changes these, so this is the one place
//! the app reads and writes files Claude Code reads. It keeps to exactly those two folders
//! and to `.md` files in them. They hold a helper's name, when to use it, its model, its
//! tools and its instructions: nothing to sign in with. Nothing else of Claude Code's is
//! opened.
//!
//! A file is a block of `key: value` lines between two `---` lines, then the instructions.
//! The app sets `name`, `description`, `model` and `tools`; every other line of the block
//! (a colour, a permission mode, hooks, whatever Claude Code learns next) is kept exactly as
//! it was written.

use std::fs;
use std::path::{Path, PathBuf};

use pp_protocol::api::agents::{
    agent_fault, agent_name_fault, AgentDef, AgentEntry, AgentScope, AgentsListResult,
};
use pp_provider::ProviderError;

/// A helper's file larger than this is not one a person wrote by hand; it is left alone.
const MAX_FILE_BYTES: u64 = 512 * 1024;
/// How far below the helpers' folder files are looked for (Claude Code reads sub-folders).
const MAX_DEPTH: usize = 3;
/// The most files looked at in one folder tree.
const MAX_FILES: usize = 500;

fn failed(what: impl std::fmt::Display) -> ProviderError {
    ProviderError::Failed(what.to_string())
}

/// The person's own Claude Code folder: `CLAUDE_CONFIG_DIR` when set, else `~/.claude`.
pub fn user_config_dir() -> Option<PathBuf> {
    pick_config_dir(|name| std::env::var_os(name).map(PathBuf::from))
}

fn pick_config_dir(var: impl Fn(&str) -> Option<PathBuf>) -> Option<PathBuf> {
    let set = |name: &str| var(name).filter(|p| p.is_absolute());
    if let Some(dir) = set("CLAUDE_CONFIG_DIR") {
        return Some(dir);
    }
    set("USERPROFILE")
        .or_else(|| set("HOME"))
        .map(|home| home.join(".claude"))
}

/// The folder a scope's helpers are kept in.
pub fn dir_of(scope: AgentScope, project: Option<&Path>, user: Option<&Path>) -> Option<PathBuf> {
    match scope {
        AgentScope::Project => project.map(|p| p.join(".claude").join("agents")),
        AgentScope::User => user.map(|u| u.join("agents")),
    }
}

// ---------------------------------------------------------------------------------------
// The file's form
// ---------------------------------------------------------------------------------------

/// One `key:` of the block with the lines that belong to it, as written.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    key: String,
    lines: Vec<String>,
}

/// A helper's file taken apart.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Parsed {
    /// Lines of the block before its first key (comments).
    lead: Vec<String>,
    entries: Vec<Entry>,
    body: String,
}

fn key_of(line: &str) -> Option<(&str, &str)> {
    let first = line.chars().next()?;
    if !(first.is_ascii_alphabetic() || first == '_') {
        return None;
    }
    let (key, rest) = line.split_once(':')?;
    let ok = key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    (ok && (rest.is_empty() || rest.starts_with([' ', '\t']))).then_some((key, rest))
}

fn parse(text: &str) -> Option<Parsed> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.lines();
    if lines.next()?.trim_end() != "---" {
        return None;
    }
    let mut lead = Vec::new();
    let mut entries: Vec<Entry> = Vec::new();
    let mut closed = false;
    let mut used = 1;
    for line in lines.by_ref() {
        used += 1;
        if line.trim_end() == "---" {
            closed = true;
            break;
        }
        if let Some((key, _)) = key_of(line) {
            entries.push(Entry {
                key: key.to_owned(),
                lines: vec![line.to_owned()],
            });
        } else if let Some(last) = entries.last_mut() {
            last.lines.push(line.to_owned());
        } else {
            lead.push(line.to_owned());
        }
    }
    if !closed {
        return None;
    }
    let body = text
        .lines()
        .skip(used)
        .collect::<Vec<_>>()
        .join("\n")
        .trim_matches(['\n', '\r'])
        .to_owned();
    Some(Parsed {
        lead,
        entries,
        body,
    })
}

/// A quoted value read: `"…"` with its escapes, `'…'` with `''` for a quote.
fn unquote(v: &str) -> Option<String> {
    if v.len() >= 2 && v.starts_with('"') && v.ends_with('"') {
        return serde_json::from_str::<String>(v)
            .ok()
            .or_else(|| Some(v[1..v.len() - 1].to_owned()));
    }
    if v.len() >= 2 && v.starts_with('\'') && v.ends_with('\'') {
        return Some(v[1..v.len() - 1].replace("''", "'"));
    }
    None
}

/// A plain value with a trailing ` # comment` taken off.
fn plain(v: &str) -> &str {
    match v.find(" #") {
        Some(i) => v[..i].trim_end(),
        None => v,
    }
}

/// What a key's lines say, as text.
fn value_of(e: &Entry) -> String {
    let first = e.lines[0]
        .split_once(':')
        .map(|(_, r)| r.trim())
        .unwrap_or("");
    let rest: Vec<&str> = e.lines[1..].iter().map(String::as_str).collect();
    if let Some(q) = unquote(first) {
        return q;
    }
    let block = first.trim_end_matches(['+', '-']);
    if block == "|" || block == ">" {
        let indent = rest
            .iter()
            .filter(|l| !l.trim().is_empty())
            .map(|l| l.len() - l.trim_start().len())
            .min()
            .unwrap_or(0);
        let parts: Vec<&str> = rest
            .iter()
            .map(|l| if l.len() >= indent { &l[indent..] } else { "" })
            .collect();
        let joined = if block == "|" {
            parts.join("\n")
        } else {
            parts.join(" ")
        };
        return joined.trim().to_owned();
    }
    let mut all = vec![plain(first)];
    all.extend(rest.iter().map(|l| l.trim()).filter(|l| !l.is_empty()));
    all.join(" ").trim().to_owned()
}

/// Splits at commas that are not inside brackets: `Read, Bash(git log:*, git diff:*)`.
fn split_tools(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut cur = String::new();
    for c in text.chars() {
        match c {
            '(' => {
                depth += 1;
                cur.push(c);
            }
            ')' => {
                depth = depth.saturating_sub(1);
                cur.push(c);
            }
            ',' if depth == 0 => out.push(std::mem::take(&mut cur)),
            _ => cur.push(c),
        }
    }
    out.push(cur);
    out.into_iter()
        .map(|t| {
            let t = t.trim();
            unquote(t).unwrap_or_else(|| t.to_owned())
        })
        .filter(|t| !t.is_empty())
        .collect()
}

/// The tools a `tools:` key names: `a, b`, `[a, b]`, or a list of `- a` lines.
fn tools_of(e: &Entry) -> Vec<String> {
    let first = e.lines[0]
        .split_once(':')
        .map(|(_, r)| r.trim())
        .unwrap_or("");
    let listed: Vec<String> = e.lines[1..]
        .iter()
        .filter_map(|l| l.trim().strip_prefix('-'))
        .map(|t| {
            let t = plain(t.trim());
            unquote(t).unwrap_or_else(|| t.to_owned())
        })
        .filter(|t| !t.is_empty())
        .collect();
    if first.is_empty() && !listed.is_empty() {
        return listed;
    }
    if let Some(inner) = first.strip_prefix('[').and_then(|f| f.strip_suffix(']')) {
        return split_tools(inner);
    }
    split_tools(&unquote(first).unwrap_or_else(|| plain(first).to_owned()))
}

fn entry<'a>(p: &'a Parsed, key: &str) -> Option<&'a Entry> {
    p.entries.iter().find(|e| e.key == key)
}

/// The helper a file's text describes, when it is one.
pub fn read_text(text: &str) -> Option<AgentDef> {
    let p = parse(text)?;
    let name = value_of(entry(&p, "name")?);
    if name.is_empty() {
        return None;
    }
    let model = entry(&p, "model")
        .map(value_of)
        .filter(|m| !m.is_empty() && m != "inherit");
    Some(AgentDef {
        name,
        description: entry(&p, "description").map(value_of).unwrap_or_default(),
        model,
        tools: entry(&p, "tools").map(tools_of).unwrap_or_default(),
        prompt: p.body,
    })
}

/// A value written so that it reads back the same: as it is when it is plain, else quoted.
fn written(v: &str) -> String {
    let special_start = v.starts_with([
        '!', '&', '*', '-', '?', '|', '>', '\'', '"', '%', '@', '`', '[', ']', '{', '}', '#', ',',
        ' ',
    ]);
    let plain = !v.is_empty()
        && !special_start
        && !v.ends_with([' ', ':'])
        && !v.contains(": ")
        && !v.contains(" #")
        && !v.chars().any(char::is_control)
        && !matches!(
            v.to_ascii_lowercase().as_str(),
            "true" | "false" | "null" | "yes" | "no" | "on" | "off" | "~"
        )
        && v.parse::<f64>().is_err();
    if plain {
        v.to_owned()
    } else {
        serde_json::to_string(v).unwrap_or_else(|_| "\"\"".into())
    }
}

/// The file's text for a helper. `was` is the file as it stood, when there was one: its
/// other keys are kept as written.
pub fn write_text(agent: &AgentDef, was: Option<&str>) -> String {
    let mut p = was.and_then(parse).unwrap_or(Parsed {
        lead: Vec::new(),
        entries: Vec::new(),
        body: String::new(),
    });
    let mut set = |key: &str, value: Option<String>| {
        let at = p.entries.iter().position(|e| e.key == key);
        match (at, value) {
            (Some(i), Some(v)) => p.entries[i].lines = vec![format!("{key}: {v}")],
            (Some(i), None) => {
                p.entries.remove(i);
            }
            (None, Some(v)) => p.entries.push(Entry {
                key: key.to_owned(),
                lines: vec![format!("{key}: {v}")],
            }),
            (None, None) => {}
        }
    };
    set("name", Some(written(&agent.name)));
    set("description", Some(written(agent.description.trim())));
    set(
        "tools",
        (!agent.tools.is_empty()).then(|| written(&agent.tools.join(", "))),
    );
    set("model", agent.model.as_deref().map(written));

    let mut out = String::from("---\n");
    for line in p.lead.iter().chain(p.entries.iter().flat_map(|e| &e.lines)) {
        out.push_str(line);
        out.push('\n');
    }
    out.push_str("---\n\n");
    out.push_str(agent.prompt.trim());
    out.push('\n');
    out
}

// ---------------------------------------------------------------------------------------
// The folders
// ---------------------------------------------------------------------------------------

/// Every `.md` file under `dir`, in name order. A folder that is not there has none.
fn files_in(dir: &Path) -> Vec<PathBuf> {
    fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
        let Ok(read) = fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = read.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            if out.len() >= MAX_FILES {
                return;
            }
            // Links are not followed: a helper's folder holds files, not ways out of it.
            let Ok(kind) = e.file_type() else { continue };
            let path = e.path();
            if kind.is_dir() {
                if depth < MAX_DEPTH {
                    walk(&path, depth + 1, out);
                }
            } else if kind.is_file()
                && path
                    .extension()
                    .is_some_and(|x| x.eq_ignore_ascii_case("md"))
            {
                out.push(path);
            }
        }
    }
    let mut out = Vec::new();
    walk(dir, 0, &mut out);
    out
}

fn read_file(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() > MAX_FILE_BYTES {
        return None;
    }
    fs::read_to_string(path).ok()
}

/// The helpers in one folder, and the files there that are not one.
fn in_dir(scope: AgentScope, dir: &Path) -> (Vec<AgentEntry>, Vec<String>) {
    let mut agents = Vec::new();
    let mut unreadable = Vec::new();
    for path in files_in(dir) {
        let shown = path.display().to_string();
        match read_file(&path).as_deref().and_then(read_text) {
            Some(agent) => agents.push(AgentEntry {
                scope,
                agent,
                path: shown,
                hidden_by_project: false,
            }),
            None => unreadable.push(shown),
        }
    }
    (agents, unreadable)
}

/// The project's helpers, then the person's own.
pub fn list(project: Option<&Path>, user: Option<&Path>) -> AgentsListResult {
    let mut agents = Vec::new();
    let mut unreadable = Vec::new();
    for scope in [AgentScope::Project, AgentScope::User] {
        if let Some(dir) = dir_of(scope, project, user) {
            let (mut a, mut u) = in_dir(scope, &dir);
            agents.append(&mut a);
            unreadable.append(&mut u);
        }
    }
    let project_names: Vec<String> = agents
        .iter()
        .filter(|e| e.scope == AgentScope::Project)
        .map(|e| e.agent.name.clone())
        .collect();
    for e in &mut agents {
        e.hidden_by_project = e.scope == AgentScope::User && project_names.contains(&e.agent.name);
    }
    AgentsListResult { agents, unreadable }
}

fn no_folder(scope: AgentScope) -> ProviderError {
    failed(match scope {
        AgentScope::Project => "A project's helper needs the project it is for.",
        AgentScope::User => "Your own Claude Code folder could not be found on this computer.",
    })
}

/// Writes through a file beside the target, so a helper is never left half written.
fn write_whole(path: &Path, text: &str) -> std::io::Result<()> {
    let mut temp = path.as_os_str().to_owned();
    temp.push(".pp-new");
    let temp = PathBuf::from(temp);
    fs::write(&temp, text)?;
    fs::rename(&temp, path).inspect_err(|_| {
        let _ = fs::remove_file(&temp);
    })
}

/// Makes a helper, or changes the one named `replaces`.
pub fn save(
    scope: AgentScope,
    project: Option<&Path>,
    user: Option<&Path>,
    agent: &AgentDef,
    replaces: Option<&str>,
) -> Result<AgentEntry, ProviderError> {
    if let Some(fault) = agent_fault(agent) {
        return Err(failed(fault));
    }
    let dir = dir_of(scope, project, user).ok_or_else(|| no_folder(scope))?;
    let (existing, _) = in_dir(scope, &dir);
    let old = match replaces {
        Some(name) => Some(
            existing
                .iter()
                .find(|e| e.agent.name == name)
                .ok_or_else(|| failed(format!("The helper \"{name}\" is not there any more.")))?,
        ),
        None => None,
    };
    let taken = existing
        .iter()
        .any(|e| e.agent.name == agent.name && Some(e.agent.name.as_str()) != replaces);
    if taken {
        return Err(failed(format!(
            "There is already a helper called \"{}\" here.",
            agent.name
        )));
    }

    let fresh = dir.join(format!("{}.md", agent.name));
    let (path, was) = match old {
        Some(e) => {
            let at = PathBuf::from(&e.path);
            let was = read_file(&at);
            // A file named after the helper follows its new name; any other name is kept.
            let named_after =
                at.file_stem().and_then(|s| s.to_str()) == Some(e.agent.name.as_str());
            let renamed = e.agent.name != agent.name && named_after;
            if renamed {
                let to = at.with_file_name(format!("{}.md", agent.name));
                if to.exists() {
                    return Err(failed(format!(
                        "A file called {}.md is already there.",
                        agent.name
                    )));
                }
                fs::rename(&at, &to)
                    .map_err(|e| failed(format!("The helper's file could not be renamed: {e}")))?;
                (to, was)
            } else {
                (at, was)
            }
        }
        None => {
            if fresh.exists() {
                return Err(failed(format!(
                    "A file called {}.md is already there, and it is not a helper this app can read.",
                    agent.name
                )));
            }
            fs::create_dir_all(&dir)
                .map_err(|e| failed(format!("The helpers' folder could not be made: {e}")))?;
            (fresh, None)
        }
    };
    write_whole(&path, &write_text(agent, was.as_deref()))
        .map_err(|e| failed(format!("The helper could not be saved: {e}")))?;
    let agent = read_file(&path)
        .as_deref()
        .and_then(read_text)
        .ok_or_else(|| failed("The helper was saved but does not read back."))?;
    Ok(AgentEntry {
        scope,
        agent,
        path: path.display().to_string(),
        hidden_by_project: false,
    })
}

/// Deletes a helper's file. A name that is not there is an error: nothing else is touched.
pub fn remove(
    scope: AgentScope,
    project: Option<&Path>,
    user: Option<&Path>,
    name: &str,
) -> Result<(), ProviderError> {
    if let Some(fault) = agent_name_fault(name) {
        return Err(failed(fault));
    }
    let dir = dir_of(scope, project, user).ok_or_else(|| no_folder(scope))?;
    let (existing, _) = in_dir(scope, &dir);
    let found = existing
        .iter()
        .find(|e| e.agent.name == name)
        .ok_or_else(|| failed(format!("The helper \"{name}\" is not there any more.")))?;
    fs::remove_file(&found.path)
        .map_err(|e| failed(format!("The helper could not be removed: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(name: &str) -> AgentDef {
        AgentDef {
            name: name.into(),
            description: "Counts words. Use when asked how long a file is.".into(),
            model: Some("haiku".into()),
            tools: vec!["Read".into(), "Bash(wc:*)".into()],
            prompt: "You count words.\n\nReply with only the number.".into(),
        }
    }

    #[test]
    fn a_file_reads_back_as_it_was_written() {
        let a = agent("word-counter");
        let text = write_text(&a, None);
        assert_eq!(
            text,
            "---\nname: word-counter\ndescription: Counts words. Use when asked how long a file is.\ntools: Read, Bash(wc:*)\nmodel: haiku\n---\n\nYou count words.\n\nReply with only the number.\n"
        );
        assert_eq!(read_text(&text), Some(a));
    }

    #[test]
    fn awkward_descriptions_survive() {
        for d in [
            "Use this: always",
            "- starts with a dash",
            "has a # hash and \"quotes\"",
            "two\nlines",
            "true",
            "42",
            "ends with colon:",
            "it's fine",
        ] {
            let mut a = agent("x");
            a.description = d.into();
            let text = write_text(&a, None);
            assert_eq!(read_text(&text).unwrap().description, d, "{text}");
        }
    }

    #[test]
    fn files_written_by_hand_are_read() {
        let text = "---\r\nname: reviewer\r\ndescription: >\r\n  Reviews code\r\n  for faults.\r\ntools:\r\n  - Read\r\n  - \"Grep\"\r\nmodel: inherit\r\ncolor: blue\r\n---\r\n\r\nReview it.\r\n";
        let a = read_text(text).unwrap();
        assert_eq!(a.name, "reviewer");
        assert_eq!(a.description, "Reviews code for faults.");
        assert_eq!(a.tools, vec!["Read", "Grep"]);
        assert_eq!(a.model, None);
        assert_eq!(a.prompt, "Review it.");

        let a = read_text("---\nname: 'q'\ndescription: \"a: b\" \ntools: [Read, Bash(git log:*, git diff:*)]\nmodel: opus # the big one\n---\nBody").unwrap();
        assert_eq!(a.description, "a: b");
        assert_eq!(a.tools, vec!["Read", "Bash(git log:*, git diff:*)"]);
        assert_eq!(a.model.as_deref(), Some("opus"));

        assert_eq!(read_text("no block"), None);
        assert_eq!(read_text("---\nname: x\nnever closed"), None);
        assert_eq!(read_text("---\ndescription: no name\n---\nbody"), None);
    }

    #[test]
    fn other_keys_are_kept_as_written() {
        let was = "---\n# mine\nname: reviewer\ncolor: blue\ndescription: old\nhooks:\n  PreToolUse:\n    - matcher: Bash\nmodel: opus\n---\n\nOld body.\n";
        let mut a = agent("reviewer");
        a.model = None;
        a.tools.clear();
        let text = write_text(&a, Some(was));
        assert_eq!(
            text,
            "---\n# mine\nname: reviewer\ncolor: blue\ndescription: Counts words. Use when asked how long a file is.\nhooks:\n  PreToolUse:\n    - matcher: Bash\n---\n\nYou count words.\n\nReply with only the number.\n"
        );
    }

    #[test]
    fn the_config_folder_is_found() {
        let home = if cfg!(windows) {
            "C:\\Users\\p"
        } else {
            "/home/p"
        };
        let other = if cfg!(windows) { "D:\\cc" } else { "/opt/cc" };
        let got = pick_config_dir(|n| (n == "HOME").then(|| PathBuf::from(home)));
        assert_eq!(got, Some(PathBuf::from(home).join(".claude")));
        let got = pick_config_dir(|n| match n {
            "CLAUDE_CONFIG_DIR" => Some(PathBuf::from(other)),
            "HOME" => Some(PathBuf::from(home)),
            _ => None,
        });
        assert_eq!(got, Some(PathBuf::from(other)));
        assert_eq!(pick_config_dir(|_| Some(PathBuf::from("relative"))), None);
    }

    #[test]
    fn helpers_are_made_listed_changed_and_removed() {
        let tmp = tempfile::tempdir().unwrap();
        let project = tmp.path().join("proj");
        let user = tmp.path().join("me");
        fs::create_dir_all(&project).unwrap();
        let (p, u) = (Some(project.as_path()), Some(user.as_path()));

        assert!(list(p, u).agents.is_empty());
        let made = save(AgentScope::Project, p, u, &agent("word-counter"), None).unwrap();
        assert!(made.path.ends_with("word-counter.md"));
        save(AgentScope::User, p, u, &agent("word-counter"), None).unwrap();
        save(AgentScope::User, p, u, &agent("mine"), None).unwrap();

        let all = list(p, u);
        let seen: Vec<_> = all
            .agents
            .iter()
            .map(|e| (e.scope, e.agent.name.as_str(), e.hidden_by_project))
            .collect();
        assert_eq!(
            seen,
            vec![
                (AgentScope::Project, "word-counter", false),
                (AgentScope::User, "mine", false),
                (AgentScope::User, "word-counter", true),
            ]
        );

        // A second of the same name is refused; so is changing one that is not there.
        assert!(save(AgentScope::Project, p, u, &agent("word-counter"), None).is_err());
        assert!(save(AgentScope::Project, p, u, &agent("x"), Some("gone")).is_err());

        // A new name moves the file; the model can be taken away.
        let mut changed = agent("counter");
        changed.model = None;
        let e = save(AgentScope::Project, p, u, &changed, Some("word-counter")).unwrap();
        assert!(e.path.ends_with("counter.md"));
        assert_eq!(e.agent.model, None);
        assert!(!project.join(".claude/agents/word-counter.md").exists());

        // Onto a name another helper has: refused, and nothing moved.
        save(AgentScope::Project, p, u, &agent("other"), None).unwrap();
        assert!(save(AgentScope::Project, p, u, &agent("other"), Some("counter")).is_err());
        assert!(project.join(".claude/agents/counter.md").exists());

        remove(AgentScope::Project, p, u, "counter").unwrap();
        assert!(remove(AgentScope::Project, p, u, "counter").is_err());
        assert!(remove(AgentScope::Project, p, u, "../me/agents/mine").is_err());
        assert!(user.join("agents/mine.md").exists());
        assert!(save(AgentScope::Project, None, u, &agent("y"), None).is_err());
    }

    #[test]
    fn a_file_that_is_no_helper_is_reported_and_left_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join(".claude").join("agents");
        fs::create_dir_all(dir.join("team")).unwrap();
        fs::write(dir.join("notes.md"), "just notes").unwrap();
        fs::write(dir.join("readme.txt"), "---\nname: no\n---\n").unwrap();
        fs::write(
            dir.join("team").join("odd-file.md"),
            "---\nname: deep\ndescription: d\n---\nGo.",
        )
        .unwrap();
        let all = list(Some(tmp.path()), None);
        assert_eq!(all.agents.len(), 1);
        assert_eq!(all.agents[0].agent.name, "deep");
        assert_eq!(all.unreadable.len(), 1);
        assert!(all.unreadable[0].ends_with("notes.md"));

        // A helper cannot be made over the file that is not one.
        assert!(save(
            AgentScope::Project,
            Some(tmp.path()),
            None,
            &agent("notes"),
            None
        )
        .is_err());
        assert_eq!(
            fs::read_to_string(dir.join("notes.md")).unwrap(),
            "just notes"
        );

        // A helper whose file has another name keeps its file when renamed.
        let mut a = agent("deeper");
        a.tools.clear();
        let e = save(
            AgentScope::Project,
            Some(tmp.path()),
            None,
            &a,
            Some("deep"),
        )
        .unwrap();
        assert!(e.path.ends_with("odd-file.md"));
        assert_eq!(e.agent.name, "deeper");
    }
}
