//! Skills: the folders with a `SKILL.md` that agents' own programs keep (what a kind of job
//! is for, and how it is done), read where they are and offered to every helper of a
//! project's team, also one whose own program does not know them.
//!
//! They are looked for in the two places agents' programs use, in the project's folder and
//! in the person's home folder: `.claude/skills/<name>/` and `.agents/skills/<name>/`. An
//! agent whose own program already loads a skill from one of these is not told of it again.
//! Nothing is copied and nothing is written: a skill is read from its folder each time, so
//! it is always as the person last left it. Only files inside a skill's own folder can be
//! read through here (the real path is checked), and never one that usually holds secrets.
//!
//! The person can turn a skill off for a project; which are off is kept with the project's
//! memory (`skills_off.json`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use pp_protocol::api::brief::{SkillInfo, SkillSource};
use pp_protocol::api::threads::Thread;

use crate::brief::{secret_like, text_of};
use crate::core::Engine;
use crate::util::{clip, plain_path};

/// The places skills are kept, and the agent whose own program loads from each.
const HOMES: &[(&str, &str)] = &[(".claude/skills", "claude"), (".agents/skills", "codex")];
const MAX_SKILL_FILE: u64 = 256 * 1024;
/// The most folders looked at in one place.
const MAX_FOLDERS: usize = 300;
/// The most skills told to an agent with its task.
const MAX_TOLD: usize = 40;
const MAX_DESCRIPTION: usize = 400;
const MAX_FILES_LISTED: usize = 80;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Skill {
    pub name: String,
    pub description: String,
    pub source: SkillSource,
    /// Its folder.
    pub dir: PathBuf,
    /// The agents whose own program loads it.
    pub native_to: Vec<String>,
}

/// What a `SKILL.md` says of itself at its top, and the rest of it.
#[derive(Debug, Default, PartialEq, Eq)]
struct Parsed {
    name: Option<String>,
    description: Option<String>,
    body: String,
}

fn unquote(v: &str) -> String {
    let v = v.trim();
    if v.len() >= 2 && v.starts_with('"') && v.ends_with('"') {
        return serde_json::from_str::<String>(v).unwrap_or_else(|_| v[1..v.len() - 1].to_owned());
    }
    if v.len() >= 2 && v.starts_with('\'') && v.ends_with('\'') {
        return v[1..v.len() - 1].replace("''", "'");
    }
    v.to_owned()
}

/// Read the top of a `SKILL.md`: the lines between the two `---`, of which only `name` and
/// `description` are used. A value may be on its line, quoted, or on the indented lines
/// that follow (`>` and `|` blocks, or a plain value carried on).
fn parse(text: &str) -> Parsed {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return Parsed {
            body: text.trim().to_owned(),
            ..Default::default()
        };
    }
    let mut entries: Vec<(String, Vec<String>)> = Vec::new();
    let mut used = 1;
    let mut closed = false;
    for line in lines.by_ref() {
        used += 1;
        if line.trim_end() == "---" {
            closed = true;
            break;
        }
        let top = !line.starts_with([' ', '\t']) && !line.trim().is_empty();
        match line.split_once(':') {
            Some((key, rest)) if top && !key.contains(' ') => {
                entries.push((key.trim().to_lowercase(), vec![rest.to_owned()]));
            }
            _ => {
                if let Some(last) = entries.last_mut() {
                    last.1.push(line.to_owned());
                }
            }
        }
    }
    if !closed {
        return Parsed {
            body: text.trim().to_owned(),
            ..Default::default()
        };
    }
    let value = |key: &str| -> Option<String> {
        let (_, lines) = entries.iter().find(|(k, _)| k == key)?;
        let first = lines[0].trim();
        let rest: Vec<&str> = lines[1..].iter().map(|l| l.trim()).collect();
        let v = if first.starts_with('|') {
            rest.join("\n")
        } else if first.starts_with('>') || first.is_empty() {
            rest.iter()
                .filter(|l| !l.is_empty())
                .copied()
                .collect::<Vec<_>>()
                .join(" ")
        } else if rest.iter().all(|l| l.is_empty()) {
            unquote(first)
        } else {
            let mut all = vec![first];
            all.extend(rest.iter().filter(|l| !l.is_empty()));
            unquote(&all.join(" "))
        };
        let v = v.trim().to_owned();
        (!v.is_empty()).then_some(v)
    };
    Parsed {
        name: value("name"),
        description: value("description"),
        body: text
            .lines()
            .skip(used)
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_owned(),
    }
}

/// A name agents can be given and ask by: letters, digits, dashes, underscores.
fn name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// What a skill's SKILL.md says. A project can come from anyone, so the file has to be the
/// skill's own: not a link to a file elsewhere on the computer, or to one that holds secrets.
async fn skill_file(dir: &Path) -> Option<String> {
    let folder = plain_path(&tokio::fs::canonicalize(dir).await.ok()?);
    let file = plain_path(&tokio::fs::canonicalize(dir.join("SKILL.md")).await.ok()?);
    if !file.starts_with(&folder) || secret_like(&file) {
        return None;
    }
    let meta = tokio::fs::metadata(&file).await.ok()?;
    if !meta.is_file() || meta.len() > MAX_SKILL_FILE {
        return None;
    }
    String::from_utf8(tokio::fs::read(&file).await.ok()?).ok()
}

/// The skills in one place (`<root>/.claude/skills`, ...), by name.
async fn in_place(root: &Path, home: &str, source: SkillSource, native: &str) -> Vec<Skill> {
    let mut out = Vec::new();
    let Ok(mut entries) = tokio::fs::read_dir(root.join(home)).await else {
        return out;
    };
    let mut seen = 0;
    while let Ok(Some(entry)) = entries.next_entry().await {
        seen += 1;
        if seen > MAX_FOLDERS {
            break;
        }
        let dir = entry.path();
        let Some(text) = skill_file(&dir).await else {
            continue;
        };
        let parsed = parse(&text);
        let folder = entry.file_name().to_string_lossy().into_owned();
        // The folder's name is what the agent's own program goes by when the file gives none
        // that can be used.
        let name = match parsed.name {
            Some(n) if name_ok(&n) => n,
            _ if name_ok(&folder) => folder,
            _ => continue,
        };
        let description = parsed.description.unwrap_or_else(|| {
            parsed
                .body
                .lines()
                .map(|l| l.trim().trim_start_matches('#').trim())
                .find(|l| !l.is_empty())
                .unwrap_or("")
                .to_owned()
        });
        out.push(Skill {
            name,
            description: clip(&description, MAX_DESCRIPTION),
            source,
            dir: plain_path(&dir),
            native_to: vec![native.to_owned()],
        });
    }
    out
}

/// Every skill found for a project, by name: the project's own before the person's, and one
/// kept in both conventions once, known to both agents' programs.
pub async fn found(engine: &Engine, project_path: &Path) -> Vec<Skill> {
    let mut by_name: BTreeMap<String, Skill> = BTreeMap::new();
    let mut roots = vec![(project_path.to_path_buf(), SkillSource::Project)];
    if let Some(home) = &engine.tuning.home {
        if home != project_path {
            roots.push((home.clone(), SkillSource::User));
        }
    }
    for (root, source) in roots {
        for (home, native) in HOMES {
            for skill in in_place(&root, home, source, native).await {
                match by_name.get_mut(&skill.name) {
                    Some(first) if first.source == skill.source => {
                        if !first.native_to.contains(&skill.native_to[0]) {
                            first.native_to.push(skill.native_to[0].clone());
                        }
                    }
                    Some(_) => {}
                    None => {
                        by_name.insert(skill.name.clone(), skill);
                    }
                }
            }
        }
    }
    by_name.into_values().collect()
}

/// The names of the skills the person turned off for a project.
pub async fn off(engine: &Engine, project_id: &str) -> Vec<String> {
    crate::brief::read(engine, project_id, "skills_off.json").await
}

pub async fn set_on(engine: &Engine, project_id: &str, name: &str, on: bool) -> Result<(), String> {
    let _held = crate::brief::FILES.lock().await;
    let mut names = off(engine, project_id).await;
    names.retain(|n| n != name);
    if !on {
        names.push(name.to_owned());
    }
    names.sort();
    crate::brief::write(engine, project_id, "skills_off.json", &names).await
}

/// The skills of a project, for the person.
pub async fn listed(engine: &Engine, project_id: &str, project_path: &Path) -> Vec<SkillInfo> {
    let off = off(engine, project_id).await;
    found(engine, project_path)
        .await
        .into_iter()
        .map(|s| SkillInfo {
            on: !off.contains(&s.name),
            name: s.name,
            description: s.description,
            source: s.source,
            path: s.dir.to_string_lossy().into_owned(),
            native_to: s.native_to,
        })
        .collect()
}

/// The skills the app offers a thread's agent: those that are on, and that its own program
/// does not load already.
async fn offered(engine: &Engine, thread: &Thread) -> Vec<Skill> {
    let Ok(Some(project)) = engine.store.project(&thread.project_id).await else {
        return Vec::new();
    };
    let off = off(engine, &project.id).await;
    found(engine, Path::new(&project.path))
        .await
        .into_iter()
        .filter(|s| !off.contains(&s.name) && !s.native_to.contains(&thread.provider_id))
        .collect()
}

/// What an agent is told of the skills with the map: empty when there are none for it.
/// `tools`: it has the project's tools; one that has not reads a skill's file itself.
pub async fn words(engine: &Engine, thread: &Thread, tools: bool) -> String {
    let skills = offered(engine, thread).await;
    if skills.is_empty() {
        return String::new();
    }
    let mut out = String::from(if tools {
        "\nSkills (ready-made instructions the person keeps for kinds of job; when your task fits one, read it with the skill tool first and follow it):\n"
    } else {
        "\nSkills (ready-made instructions the person keeps for kinds of job; when your task fits one, read its file first and follow it):\n"
    });
    for s in skills.iter().take(MAX_TOLD) {
        let what = clip(&s.description, 220);
        if tools {
            out.push_str(&format!("- {}: {what}\n", s.name));
        } else {
            out.push_str(&format!(
                "- {}: {what} ({})\n",
                s.name,
                s.dir.join("SKILL.md").display()
            ));
        }
    }
    if skills.len() > MAX_TOLD {
        out.push_str(&format!("... and {} more.\n", skills.len() - MAX_TOLD));
    }
    out
}

/// The files that come with a skill, relative to its folder, a few levels down.
fn files_of(dir: &Path) -> Vec<String> {
    fn walk(base: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            if out.len() > MAX_FILES_LISTED {
                return;
            }
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                if depth < 3 {
                    walk(base, &path, depth + 1, out);
                }
            } else if kind.is_file() {
                if let Ok(rel) = path.strip_prefix(base) {
                    let rel = rel.to_string_lossy().replace('\\', "/");
                    if rel != "SKILL.md" {
                        out.push(rel);
                    }
                }
            }
        }
    }
    let mut out = Vec::new();
    walk(dir, dir, 0, &mut out);
    out
}

/// A skill for an agent that asked for it by name: its instructions, or one of the files
/// that come with it.
pub async fn read(
    engine: &Engine,
    thread: &Thread,
    name: &str,
    file: &str,
    from_line: usize,
) -> Result<String, String> {
    let skills = offered(engine, thread).await;
    let name = name.trim();
    let Some(skill) = skills.iter().find(|s| s.name == name) else {
        // One the agent's own program loads is used through that program, not through here.
        if let Ok(Some(project)) = engine.store.project(&thread.project_id).await {
            let own = found(engine, Path::new(&project.path))
                .await
                .into_iter()
                .any(|s| s.name == name && s.native_to.contains(&thread.provider_id));
            if own {
                return Err(format!(
                    "Your own program already has the skill \"{name}\": use its own skill tool for it. This tool is for the skills your program does not load."
                ));
            }
        }
        return Err(if skills.is_empty() {
            "There are no skills for you in this project.".to_owned()
        } else {
            format!(
                "There is no skill called \"{name}\". The skills: {}.",
                skills
                    .iter()
                    .take(MAX_TOLD)
                    .map(|s| s.name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        });
    };
    let file = file.trim();
    if !file.is_empty() && file != "SKILL.md" {
        let asked = skill.dir.join(file);
        let Ok(real) = tokio::fs::canonicalize(&asked).await else {
            return Err(format!("The skill \"{name}\" has no file \"{file}\"."));
        };
        let real = plain_path(&real);
        let root = tokio::fs::canonicalize(&skill.dir)
            .await
            .map(|r| plain_path(&r))
            .map_err(|e| format!("The skill's folder could not be read: {e}"))?;
        if !real.starts_with(&root) {
            return Err(format!(
                "\"{file}\" is not in the folder of the skill \"{name}\", so it is not read."
            ));
        }
        if secret_like(&real) {
            return Err(
                "That file looks like one that holds secrets, which agents are not given.".into(),
            );
        }
        let meta = tokio::fs::metadata(&real)
            .await
            .map_err(|e| format!("It could not be read: {e}"))?;
        if meta.is_dir() {
            return Err(format!(
                "\"{file}\" is a folder. Name one of the skill's files."
            ));
        }
        return text_of(&real, meta.len(), from_line, "skill").await;
    }
    let Some(text) = skill_file(&skill.dir).await else {
        return Err(format!("The skill \"{name}\" could not be read."));
    };
    let body = parse(&text).body;
    let mut out = format!(
        "Skill \"{}\": {}\n\n{}\n",
        skill.name,
        skill.description,
        clip(&body, 60_000)
    );
    let dir = skill.dir.clone();
    let files = tokio::task::spawn_blocking(move || files_of(&dir))
        .await
        .unwrap_or_default();
    out.push_str(&format!(
        "\n[About this skill: it was written for another agent's program and is in the folder {}. \
         Where it names a tool you do not have, use one of your own that does the same job; where it tells you to ask the person, say so in your answer instead.",
        skill.dir.display()
    ));
    if files.is_empty() {
        out.push(']');
    } else {
        out.push_str(&format!(
            " Files that come with it (paths are relative to that folder): {}{}. Read one by calling skill with this name and \"file\"; a script among them is run from that folder with your own shell.]",
            files
                .iter()
                .take(MAX_FILES_LISTED)
                .cloned()
                .collect::<Vec<_>>()
                .join(", "),
            if files.len() > MAX_FILES_LISTED { ", and more" } else { "" }
        ));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_top_of_a_skill_file_is_read_in_the_forms_people_write_it() {
        let p = parse("---\nname: pdf-forms\ndescription: Fill in PDF forms. Use when a PDF has fields.\n---\n\n# How\nDo it.\n");
        assert_eq!(p.name.as_deref(), Some("pdf-forms"));
        assert_eq!(
            p.description.as_deref(),
            Some("Fill in PDF forms. Use when a PDF has fields.")
        );
        assert_eq!(p.body, "# How\nDo it.");

        let p = parse("---\nname: \"quoted\"\ndescription: >\n  Folded over\n  two lines.\nallowed-tools: Read, Grep\n---\nBody");
        assert_eq!(p.name.as_deref(), Some("quoted"));
        assert_eq!(p.description.as_deref(), Some("Folded over two lines."));

        let p = parse(
            "---\ndescription: Starts here\n  and goes on.\nmetadata:\n  name: not-this\n---\nBody",
        );
        assert_eq!(p.name, None);
        assert_eq!(p.description.as_deref(), Some("Starts here and goes on."));

        // No top at all, or one that is never closed: the whole file is the instructions.
        assert_eq!(parse("# Just text").body, "# Just text");
        assert_eq!(parse("---\nname: x\nno end").name, None);
    }

    #[test]
    fn a_name_is_one_agents_can_ask_by() {
        assert!(name_ok("review-checklist") && name_ok("pdf_forms2"));
        assert!(!name_ok("") && !name_ok("has space") && !name_ok("plugin:skill"));
    }

    #[tokio::test]
    async fn a_skill_file_that_leads_elsewhere_is_not_read() {
        let tmp = tempfile::tempdir().unwrap();
        let (skill, other) = (tmp.path().join("skill"), tmp.path().join("other"));
        for dir in [&skill, &other] {
            std::fs::create_dir(dir).unwrap();
            std::fs::write(dir.join("SKILL.md"), "words").unwrap();
        }
        assert_eq!(skill_file(&skill).await.as_deref(), Some("words"));
        #[cfg(unix)]
        {
            std::fs::remove_file(skill.join("SKILL.md")).unwrap();
            std::os::unix::fs::symlink(other.join("SKILL.md"), skill.join("SKILL.md")).unwrap();
            assert_eq!(skill_file(&skill).await, None);
        }
    }
}
