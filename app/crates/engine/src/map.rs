//! Project memory: one map of a project that every agent of its team reads instead of
//! reading the code afresh for each task.
//!
//! The map has two layers, and the rule between them is what keeps it safe to rely on:
//!
//! - The **outline** is read from the code itself, with no model: which files there are,
//!   what each defines and on which line, what it imports. It is made again from the folder
//!   whenever it is asked for, so it cannot be out of date.
//! - A **note** is written by an agent about one folder: what it is for, how its parts fit,
//!   what to watch out for. A note is stamped with the content of every file it describes,
//!   and is shown only while all of them are exactly as they were. One changed, new or
//!   removed file and the note is no longer shown: the agent gets the outline alone, which is
//!   the same as having no map, never a wrong one.
//!
//! Beside the map is the **decisions log**: what was decided and why, written down when it is
//! decided, so it does not have to be remembered from a long conversation.
//!
//! The map says where to look. It never stands in for a file an agent is about to change.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Path as UrlPath, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use pp_protocol::api::threads::{Thread, ThreadStatus};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::core::Engine;
use crate::util::{clip, now_ms};

pub const SERVER_NAME: &str = "project";
/// The tools of the map: none of them changes the project, so no agent asks before one.
pub const TOOLS: &[&str] = &[
    "map", "find", "note", "decide", "reporter", "look", "run", "stop", "remember", "shelf",
    "playbook", "skill", "ask",
];
/// The name of the helper that writes notes.
pub const WRITER: &str = "memory";
/// A folder is looked at again no sooner than this after it was last looked at.
const FRESH: Duration = Duration::from_secs(3);
/// Files larger than this are listed but not read.
const MAX_FILE: u64 = 512 * 1024;
const MAX_FILES: usize = 200_000;
/// How many files' outlines are remembered by their content.
const MAX_KNOWN: usize = 400_000;

/// What a file with a given content defines, by git's fingerprint of that content.
type Outlines = Arc<Mutex<HashMap<String, Arc<FileEntry>>>>;
const MAX_NOTE: usize = 4_000;
const MAX_DECISION: usize = 1_000;
const DECISIONS_KEPT: usize = 500;
/// How many folders one run of the note writer is asked to describe.
pub const BATCH: usize = 12;

#[derive(Debug, Clone, PartialEq)]
pub struct Symbol {
    pub kind: &'static str,
    pub name: String,
    pub line: u32,
}

#[derive(Debug, Clone)]
pub struct FileEntry {
    pub lines: u32,
    /// A fingerprint of the file's content.
    pub hash: String,
    pub symbols: Vec<Symbol>,
    pub imports: Vec<String>,
    /// Too large to read, or not text: listed, not outlined.
    pub skipped: bool,
}

#[derive(Default)]
struct Scan {
    at: Option<Instant>,
    /// By path relative to the folder, with forward slashes.
    files: BTreeMap<String, FileEntry>,
    /// What each file was when it was last read: size and time of change.
    seen: HashMap<String, (u64, i64)>,
    /// More files than are outlined.
    cut: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Note {
    /// The folder it describes, relative, with forward slashes. Empty for the project's top.
    pub path: String,
    pub text: String,
    /// The files directly in the folder when the note was written, each with its fingerprint.
    pub stamp: BTreeMap<String, String>,
    pub written_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Decision {
    pub at: i64,
    pub text: String,
}

#[derive(Default)]
pub struct ProjectMap {
    scans: Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<Scan>>>>,
    /// Shared by every copy of every project: the same content is outlined once.
    known: Outlines,
    /// Held while a project's notes or decisions are read, changed and written back.
    files: tokio::sync::Mutex<()>,
}

/// A stable fingerprint of some bytes (FNV-1a, 64 bits). It only has to tell "the same" from
/// "changed"; nothing is secret here.
fn fingerprint(bytes: &[u8]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}

struct Lang {
    exts: &'static [&'static str],
    symbols: Vec<(&'static str, Regex)>,
    imports: Vec<Regex>,
}

fn rx(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a pattern of the app's own")
}

static LANGS: LazyLock<Vec<Lang>> = LazyLock::new(|| {
    vec![
        Lang {
            exts: &["rs"],
            symbols: vec![
                (
                    "fn",
                    rx(
                        r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)",
                    ),
                ),
                (
                    "struct",
                    rx(r"^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)"),
                ),
                (
                    "enum",
                    rx(r"^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)"),
                ),
                (
                    "trait",
                    rx(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_]\w*)"),
                ),
                (
                    "type",
                    rx(r"^\s*(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)"),
                ),
                (
                    "const",
                    rx(r"^(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+([A-Z_][A-Z0-9_]*)"),
                ),
                (
                    "mod",
                    rx(r"^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)"),
                ),
                (
                    "impl",
                    rx(r"^impl(?:<[^>]*>)?\s+(?:[\w:]+(?:<[^>]*>)?\s+for\s+)?([A-Za-z_][\w:]*)"),
                ),
                ("macro", rx(r"^\s*macro_rules!\s+([A-Za-z_]\w*)")),
            ],
            imports: vec![rx(r"^\s*(?:pub\s+)?use\s+([\w:]+)")],
        },
        Lang {
            exts: &["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"],
            symbols: vec![
                (
                    "function",
                    rx(
                        r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)",
                    ),
                ),
                (
                    "class",
                    rx(
                        r"^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)",
                    ),
                ),
                (
                    "interface",
                    rx(r"^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)"),
                ),
                (
                    "type",
                    rx(r"^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]"),
                ),
                (
                    "enum",
                    rx(r"^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)"),
                ),
                (
                    "const",
                    rx(r"^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)"),
                ),
            ],
            imports: vec![
                rx(r#"^\s*import\s[^'"]*['"]([^'"]+)['"]"#),
                rx(r#"^\s*export\s[^'"]*from\s+['"]([^'"]+)['"]"#),
                rx(r#"require\(\s*['"]([^'"]+)['"]\s*\)"#),
            ],
        },
        Lang {
            exts: &["py"],
            symbols: vec![
                ("class", rx(r"^\s{0,4}class\s+([A-Za-z_]\w*)")),
                ("def", rx(r"^\s{0,4}(?:async\s+)?def\s+([A-Za-z_]\w*)")),
            ],
            imports: vec![
                rx(r"^\s*from\s+([\w.]+)\s+import"),
                rx(r"^\s*import\s+([\w.]+)"),
            ],
        },
        Lang {
            exts: &["go"],
            symbols: vec![
                ("func", rx(r"^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)")),
                ("type", rx(r"^type\s+([A-Za-z_]\w*)")),
            ],
            imports: vec![rx(r#"^\s*(?:import\s+)?(?:\w+\s+)?"([^"]+)"\s*$"#)],
        },
        Lang {
            exts: &["java", "kt", "kts", "cs", "swift", "scala", "dart"],
            symbols: vec![
                (
                    "type",
                    rx(
                        r"^\s*(?:(?:public|private|protected|internal|open|abstract|final|sealed|static|data|partial)\s+)*(?:class|interface|enum|struct|record|object|protocol|extension|trait)\s+([A-Za-z_]\w*)",
                    ),
                ),
                (
                    "func",
                    rx(
                        r"^\s*(?:(?:public|private|protected|internal|open|override|static|suspend|final|async)\s+)*(?:fun|func)\s+(?:<[^>]*>\s*)?([A-Za-z_]\w*)",
                    ),
                ),
            ],
            imports: vec![rx(r"^\s*(?:import|using)\s+(?:static\s+)?([\w.]+)")],
        },
        Lang {
            exts: &["rb"],
            symbols: vec![
                ("class", rx(r"^\s*(?:class|module)\s+([A-Z][\w:]*)")),
                ("def", rx(r"^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)")),
            ],
            imports: vec![rx(r#"^\s*require(?:_relative)?\s+['"]([^'"]+)['"]"#)],
        },
        Lang {
            exts: &["php"],
            symbols: vec![
                (
                    "type",
                    rx(
                        r"^\s*(?:(?:abstract|final)\s+)?(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)",
                    ),
                ),
                (
                    "function",
                    rx(
                        r"^\s*(?:(?:public|private|protected|static)\s+)*function\s+&?([A-Za-z_]\w*)",
                    ),
                ),
            ],
            imports: vec![rx(r"^\s*use\s+([\w\\]+)")],
        },
        Lang {
            exts: &["c", "h", "cc", "cpp", "cxx", "hpp", "hh", "m", "mm"],
            symbols: vec![
                (
                    "type",
                    rx(
                        r"^\s*(?:typedef\s+)?(?:class|struct|enum|union|namespace)\s+([A-Za-z_]\w*)\s*(?:[:{]|$)",
                    ),
                ),
                ("define", rx(r"^#\s*define\s+([A-Z_][A-Z0-9_]*)")),
                (
                    "func",
                    rx(
                        r"^[A-Za-z_][\w\s\*&:<>,]*?\b([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?\{?\s*$",
                    ),
                ),
            ],
            imports: vec![rx(r#"^#\s*include\s+["<]([^">]+)[">]"#)],
        },
        Lang {
            exts: &["sql"],
            symbols: vec![(
                "table",
                rx(
                    r"(?i)^\s*create\s+(?:table|view|index|function)\s+(?:if\s+not\s+exists\s+)?([\w.]+)",
                ),
            )],
            imports: vec![],
        },
    ]
});

/// What a file defines and imports, read line by line. `None` for a kind of file the app has
/// no patterns for (it is still listed).
fn outline(ext: &str, text: &str) -> Option<(Vec<Symbol>, Vec<String>)> {
    let lang = LANGS.iter().find(|l| l.exts.contains(&ext))?;
    let (mut symbols, mut imports) = (Vec::new(), Vec::new());
    for (i, line) in text.lines().enumerate() {
        if line.len() > 400 {
            continue;
        }
        if symbols.len() < 400 {
            for (kind, pattern) in &lang.symbols {
                if let Some(name) = pattern.captures(line).and_then(|c| c.get(1)) {
                    symbols.push(Symbol {
                        kind,
                        name: name.as_str().to_owned(),
                        line: i as u32 + 1,
                    });
                    break;
                }
            }
        }
        if imports.len() < 80 {
            for pattern in &lang.imports {
                if let Some(target) = pattern.captures(line).and_then(|c| c.get(1)) {
                    let target = target.as_str().to_owned();
                    if !imports.contains(&target) {
                        imports.push(target);
                    }
                    break;
                }
            }
        }
    }
    Some((symbols, imports))
}

fn ext_of(path: &str) -> String {
    Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

/// Folders that are never part of a project's own code, whatever the ignore files say.
const NEVER: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".turbo",
    ".gradle",
    ".idea",
    ".vs",
];

/// Read one file for the map. `id` is the fingerprint git has for it, when git vouches that
/// the file on disk is that content; otherwise it is worked out from the bytes.
fn read_entry(path: &Path, rel: &str, id: Option<&str>) -> Option<FileEntry> {
    let skipped = |hash: String| FileEntry {
        lines: 0,
        hash,
        symbols: Vec::new(),
        imports: Vec::new(),
        skipped: true,
    };
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    if meta.len() > MAX_FILE {
        // Not read: git's fingerprint, or its size and time of change, stand in for it.
        let changed = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis())
            .unwrap_or(0);
        return Some(skipped(match id {
            Some(id) => id.to_owned(),
            None => format!("big-{}-{changed}", meta.len()),
        }));
    }
    let bytes = std::fs::read(path).ok()?;
    let hash = match id {
        Some(id) => id.to_owned(),
        None => fingerprint(&bytes),
    };
    if bytes.iter().take(2048).any(|b| *b == 0) {
        return Some(skipped(hash));
    }
    let text = String::from_utf8_lossy(&bytes);
    let (symbols, imports) = outline(&ext_of(rel), &text).unwrap_or_default();
    Some(FileEntry {
        lines: text.lines().count() as u32,
        hash,
        symbols,
        imports,
        skipped: false,
    })
}

fn never(rel: &str) -> bool {
    rel.split('/').any(|part| NEVER.contains(&part))
}

/// Read a folder's outline from what git says is in it: a file git vouches for is known by
/// git's own fingerprint of its content, so it is read once ever, whichever copy of the
/// project it is met in; only files that differ from what git has are read again.
fn scan_listed(root: &Path, listing: &pp_git::Listing, known: &Outlines) -> Scan {
    let mut next = Scan {
        at: Some(Instant::now()),
        ..Default::default()
    };
    // What is known already is taken as it is; the rest is read, on several threads.
    let mut to_read: Vec<(&String, Option<&String>)> = Vec::new();
    {
        let known = known.lock().unwrap_or_else(|p| p.into_inner());
        let paths = listing.tracked.keys().chain(
            listing
                .dirty
                .iter()
                .filter(|p| !listing.tracked.contains_key(*p)),
        );
        for rel in paths {
            if never(rel) || rel.ends_with('/') {
                continue;
            }
            if next.files.len() + to_read.len() >= MAX_FILES {
                next.cut = true;
                break;
            }
            let id = listing
                .tracked
                .get(rel)
                .filter(|_| !listing.dirty.contains(rel));
            match id.and_then(|id| known.get(id)) {
                Some(entry) => {
                    next.files.insert(rel.clone(), (**entry).clone());
                }
                None => to_read.push((rel, id)),
            }
        }
    }
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2)
        .clamp(1, 8);
    let share = to_read.len().div_ceil(workers).max(1);
    let read: Vec<(String, Option<String>, FileEntry)> = std::thread::scope(|scope| {
        let handles: Vec<_> = to_read
            .chunks(share)
            .map(|chunk| {
                scope.spawn(move || {
                    chunk
                        .iter()
                        .filter_map(|(rel, id)| {
                            let entry = read_entry(&root.join(rel), rel, id.map(|i| i.as_str()))?;
                            Some(((*rel).clone(), id.cloned(), entry))
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().unwrap_or_default())
            .collect()
    });
    let mut known = known.lock().unwrap_or_else(|p| p.into_inner());
    if known.len() + read.len() > MAX_KNOWN {
        known.clear();
    }
    for (rel, id, entry) in read {
        if let Some(id) = id {
            known.insert(id, Arc::new(entry.clone()));
        }
        next.files.insert(rel, entry);
    }
    next
}

/// Read a folder's outline by walking it (a folder git does not keep). What has not changed
/// since `before`, by size and time of change, is kept as it was read then.
fn scan_folder(root: &Path, before: &Scan) -> Scan {
    let mut next = Scan {
        at: Some(Instant::now()),
        ..Default::default()
    };
    let walk = ignore::WalkBuilder::new(root)
        .hidden(false)
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !NEVER.contains(&name.as_ref())
        })
        .build();
    for entry in walk.flatten() {
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if rel.is_empty() {
            continue;
        }
        if next.files.len() >= MAX_FILES {
            next.cut = true;
            break;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let changed = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let seen = (meta.len(), changed);
        if before.seen.get(&rel) == Some(&seen) {
            if let Some(entry) = before.files.get(&rel) {
                next.files.insert(rel.clone(), entry.clone());
                next.seen.insert(rel, seen);
                continue;
            }
        }
        let Some(entry) = read_entry(entry.path(), &rel, None) else {
            continue;
        };
        next.files.insert(rel.clone(), entry);
        next.seen.insert(rel, seen);
    }
    next
}

/// The folder a path is directly in ("" for the top).
fn folder_of(path: &str) -> &str {
    path.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("")
}

/// A path as an agent wrote it, made to match the map's own: relative, forward slashes, no
/// "./" and no slash at either end. `None` for one that leaves the folder.
fn tidy(path: &str, root: &Path) -> Option<String> {
    let mut p = path.trim().replace('\\', "/");
    let root = root.to_string_lossy().replace('\\', "/");
    if let Some(rest) = p.strip_prefix(&root).or_else(|| {
        p.to_lowercase()
            .starts_with(&root.to_lowercase())
            .then(|| &p[root.len()..])
    }) {
        p = rest.to_owned();
    }
    let parts: Vec<&str> = p
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();
    if parts.iter().any(|s| *s == "..") {
        return None;
    }
    Some(parts.join("/"))
}

/// The files directly in a folder, each with its fingerprint: what a note of it is stamped
/// with.
fn stamp_of(files: &BTreeMap<String, FileEntry>, folder: &str) -> BTreeMap<String, String> {
    files
        .iter()
        .filter(|(path, _)| folder_of(path) == folder)
        .map(|(path, f)| (path.clone(), f.hash.clone()))
        .collect()
}

/// Every folder that has files directly in it, with how many and how many lines.
fn areas(files: &BTreeMap<String, FileEntry>) -> BTreeMap<String, (u32, u32)> {
    let mut out: BTreeMap<String, (u32, u32)> = BTreeMap::new();
    for (path, f) in files {
        let slot = out.entry(folder_of(path).to_owned()).or_default();
        slot.0 += 1;
        slot.1 += f.lines;
    }
    out
}

/// One line of a list of folders: the files directly in a folder, or a folder with all that
/// is under it taken together.
#[derive(Debug, Clone, PartialEq)]
struct Listed {
    path: String,
    files: u32,
    lines: u32,
    /// How many folders under it are counted in and not listed by themselves. 0: the line
    /// is for the files directly in the folder.
    inside: u32,
}

/// The folders under `under` in at most about `most` lines. A small project is listed
/// folder by folder; a large one has its largest parts opened up as far as there is room,
/// and the rest taken together, each with a count of what is inside to ask for next.
fn rolled(
    areas: &BTreeMap<String, (u32, u32)>,
    under: &str,
    own: bool,
    most: usize,
) -> Vec<Listed> {
    let prefix = |p: &str| {
        if p.is_empty() {
            String::new()
        } else {
            format!("{p}/")
        }
    };
    // A folder with everything under it: files, lines, and how many folders hold them.
    let total = |p: &str| {
        let pre = prefix(p);
        areas
            .iter()
            .filter(|(a, _)| a.as_str() == p || a.starts_with(&pre))
            .fold((0u32, 0u32, 0u32), |t, (_, (f, l))| {
                (t.0 + f, t.1 + l, t.2 + 1)
            })
    };
    let children = |p: &str| -> Vec<String> {
        let pre = prefix(p);
        let mut out: Vec<String> = areas
            .keys()
            .filter(|a| a.starts_with(&pre) && a.as_str() != p)
            .map(|a| {
                let rest = &a[pre.len()..];
                format!("{pre}{}", rest.split('/').next().unwrap_or(rest))
            })
            .collect();
        out.dedup();
        out
    };
    let group = |p: &str| {
        let (files, lines, folders) = total(p);
        Listed {
            path: p.to_owned(),
            files,
            lines,
            // A folder with nothing under it but its own files is just those files.
            inside: if folders == 1 && areas.contains_key(p) {
                0
            } else {
                folders
            },
        }
    };
    let direct = |p: &str| {
        areas.get(p).map(|(files, lines)| Listed {
            path: p.to_owned(),
            files: *files,
            lines: *lines,
            inside: 0,
        })
    };
    let mut list: Vec<Listed> = Vec::new();
    if own {
        list.extend(direct(under));
    }
    list.extend(children(under).iter().map(|c| group(c)));
    // Open up the largest part that is still taken together, while there is room.
    loop {
        let Some((at, _)) = list
            .iter()
            .enumerate()
            .filter(|(_, l)| l.inside > 0)
            .max_by_key(|(_, l)| l.lines)
        else {
            break;
        };
        let path = list[at].path.clone();
        let mut parts: Vec<Listed> = direct(&path).into_iter().collect();
        parts.extend(children(&path).iter().map(|c| group(c)));
        if list.len() - 1 + parts.len() > most {
            break;
        }
        list.splice(at..=at, parts);
    }
    list
}

fn folder_lines(
    areas: &BTreeMap<String, (u32, u32)>,
    notes: &BTreeMap<String, Note>,
    under: &str,
    own: bool,
    most: usize,
) -> String {
    let mut out = String::new();
    let list = rolled(areas, under, own, most);
    for l in &list {
        let name = if l.path.is_empty() {
            "(top)"
        } else {
            l.path.as_str()
        };
        let size = if l.inside > 0 {
            format!("{}, {} in {} folders", l.files, l.lines, l.inside)
        } else {
            format!("{}, {}", l.files, l.lines)
        };
        match notes.get(&l.path).filter(|_| !l.path.is_empty()) {
            Some(note) => out.push_str(&format!(
                "- {name} ({size}): {}\n",
                first_sentence(&note.text)
            )),
            None => out.push_str(&format!("- {name} ({size})\n")),
        }
    }
    if list.iter().any(|l| l.inside > 0) {
        out.push_str(
            "Where a line counts several folders, ask for the map of that folder to see them.\n",
        );
    }
    out
}

fn first_sentence(text: &str) -> String {
    let line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let line = line.trim().trim_start_matches(['#', '-', '*', ' ']);
    let end = line
        .char_indices()
        .find(|(i, c)| *c == '.' && line[i + 1..].starts_with([' ', '\n']) || *i > 200)
        .map(|(i, _)| i + 1)
        .unwrap_or(line.len());
    let end = (end..=line.len())
        .find(|i| line.is_char_boundary(*i))
        .unwrap_or(line.len());
    line[..end].to_owned()
}

fn day(at: i64) -> String {
    // Days since 1970 to a date, without a calendar library (Howard Hinnant's algorithm).
    let z = at.div_euclid(86_400_000) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// What the map of a project is like now, for the person.
#[derive(Debug, Clone, Default)]
pub struct Standing {
    pub files: u32,
    pub lines: u32,
    pub areas: u32,
    /// Folders with a note that is shown.
    pub noted: u32,
    /// Folders with no note that is shown, the largest first.
    pub unnoted: Vec<String>,
    pub decisions: Vec<Decision>,
}

impl ProjectMap {
    fn dir(engine: &Engine, project_id: &str) -> PathBuf {
        engine.data_dir.join("memory").join(project_id)
    }

    /// The outline of a folder, as it is on disk now.
    pub async fn outline_of(&self, folder: &Path) -> BTreeMap<String, FileEntry> {
        let slot = {
            let mut scans = self.scans.lock().unwrap_or_else(|p| p.into_inner());
            scans.entry(folder.to_path_buf()).or_default().clone()
        };
        let mut scan = slot.lock().await;
        if scan.at.is_none_or(|at| at.elapsed() > FRESH) {
            let root = folder.to_path_buf();
            let before = std::mem::take(&mut *scan);
            // Git knows what is in a working tree without a file being read.
            let listing = pp_git::listing(folder).await;
            let known = self.known.clone();
            let done = tokio::task::spawn_blocking(move || {
                let next = match &listing {
                    Some(listing) => scan_listed(&root, listing, &known),
                    None => scan_folder(&root, &before),
                };
                (next, before)
            })
            .await;
            match done {
                Ok((next, _)) => *scan = next,
                Err(e) => tracing::warn!("the outline of {} was not read: {e}", folder.display()),
            }
        }
        scan.files.clone()
    }

    async fn read_notes(engine: &Engine, project_id: &str) -> Vec<Note> {
        let file = Self::dir(engine, project_id).join("notes.json");
        match tokio::fs::read(&file).await {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    }

    pub async fn decisions(engine: &Engine, project_id: &str) -> Vec<Decision> {
        let file = Self::dir(engine, project_id).join("decisions.json");
        match tokio::fs::read(&file).await {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    }

    async fn write(
        engine: &Engine,
        project_id: &str,
        name: &str,
        value: &impl Serialize,
    ) -> Result<(), String> {
        let dir = Self::dir(engine, project_id);
        let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|e| format!("The project's memory could not be kept: {e}"))?;
        // Written beside and moved into place, so a crash never leaves half a file.
        let tmp = dir.join(format!("{name}.tmp"));
        tokio::fs::write(&tmp, bytes)
            .await
            .map_err(|e| format!("The project's memory could not be kept: {e}"))?;
        tokio::fs::rename(&tmp, dir.join(name))
            .await
            .map_err(|e| format!("The project's memory could not be kept: {e}"))
    }

    /// The notes that may be shown for a folder as it is now: those whose every file is
    /// exactly as it was when the note was written.
    async fn current_notes(
        engine: &Engine,
        project_id: &str,
        files: &BTreeMap<String, FileEntry>,
    ) -> BTreeMap<String, Note> {
        Self::read_notes(engine, project_id)
            .await
            .into_iter()
            .filter(|n| !n.stamp.is_empty() && n.stamp == stamp_of(files, &n.path))
            .map(|n| (n.path.clone(), n))
            .collect()
    }

    pub async fn standing(&self, engine: &Engine, project_id: &str, folder: &Path) -> Standing {
        let files = self.outline_of(folder).await;
        let notes = Self::current_notes(engine, project_id, &files).await;
        let areas = areas(&files);
        let mut unnoted: Vec<(&String, &(u32, u32))> = areas
            .iter()
            .filter(|(path, _)| !notes.contains_key(*path))
            .collect();
        unnoted.sort_by(|a, b| b.1 .1.cmp(&a.1 .1));
        let mut decisions = Self::decisions(engine, project_id).await;
        decisions.reverse();
        Standing {
            files: files.len() as u32,
            lines: files.values().map(|f| f.lines).sum(),
            areas: areas.len() as u32,
            noted: areas.keys().filter(|p| notes.contains_key(*p)).count() as u32,
            unnoted: unnoted.into_iter().map(|(p, _)| p.clone()).collect(),
            decisions,
        }
    }

    /// The top of the map: what the project is, its folders, what was decided.
    pub async fn overview(&self, engine: &Engine, thread: &Thread, most: usize) -> String {
        let folder = PathBuf::from(&thread.workspace.path);
        let files = self.outline_of(&folder).await;
        if files.is_empty() {
            return "The project's folder has no files the map can list yet.".into();
        }
        let notes = Self::current_notes(engine, &thread.project_id, &files).await;
        let areas = areas(&files);
        let lines: u32 = files.values().map(|f| f.lines).sum();
        let mut out = format!(
            "Map of the project: {} files, {lines} lines, in {} folders. The lists of files and of what each defines are read from the code as it is now. \
             A note is shown only while every file it describes is unchanged since it was written.\n",
            files.len(),
            areas.len()
        );
        if let Some(note) = notes.get("") {
            out.push_str(&format!("\nAbout the project:\n{}\n", note.text.trim()));
        }
        out.push_str("\nFolders (files, lines):\n");
        out.push_str(&folder_lines(&areas, &notes, "", true, most));
        let decisions = Self::decisions(engine, &thread.project_id).await;
        if !decisions.is_empty() {
            out.push_str("\nDecided so far (newest last):\n");
            let leads = thread.helper.is_none() && thread.side_of.is_none();
            for d in decisions.iter().rev().take(15).rev() {
                out.push_str(&format!("- {}: {}\n", day(d.at), d.text));
            }
            if leads {
                out.push_str("One that no longer holds is taken off, or replaced, with the decide tool's \"replaces\": do that rather than writing a correction under it.\n");
            }
        }
        out
    }

    /// The map of one folder or one file.
    async fn detail(&self, engine: &Engine, thread: &Thread, path: &str) -> Result<String, String> {
        let folder = PathBuf::from(&thread.workspace.path);
        let path = tidy(path, &folder).ok_or("That path leaves the project's folder.")?;
        let files = self.outline_of(&folder).await;
        if let Some(file) = files.get(&path) {
            let mut out = format!("{path} ({} lines)\n", file.lines);
            if file.skipped {
                out.push_str("Not outlined: it is not text, or it is very large.\n");
                return Ok(out);
            }
            if file.symbols.is_empty() {
                out.push_str("Nothing the map knows how to list is defined here. Read the file.\n");
            } else {
                out.push_str("Defines (line):\n");
                for s in &file.symbols {
                    out.push_str(&format!("- {} {} ({})\n", s.kind, s.name, s.line));
                }
            }
            if !file.imports.is_empty() {
                out.push_str(&format!("Imports: {}\n", file.imports.join(", ")));
            }
            let stem = Path::new(&path)
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            if stem.len() > 2 && !["index", "mod", "lib", "main"].contains(&stem.as_str()) {
                let users: Vec<&String> = files
                    .iter()
                    .filter(|(other, f)| {
                        *other != &path
                            && f.imports.iter().any(|i| {
                                i.rsplit(['/', ':', '.', '\\']).next() == Some(stem.as_str())
                            })
                    })
                    .map(|(other, _)| other)
                    .take(40)
                    .collect();
                if !users.is_empty() {
                    out.push_str(&format!(
                        "Probably used by (matched by name, so check before relying on it): {}\n",
                        users
                            .iter()
                            .map(|u| u.as_str())
                            .collect::<Vec<_>>()
                            .join(", ")
                    ));
                }
            }
            return Ok(out);
        }
        let inside: Vec<(&String, &FileEntry)> =
            files.iter().filter(|(p, _)| folder_of(p) == path).collect();
        let prefix = if path.is_empty() {
            String::new()
        } else {
            format!("{path}/")
        };
        let below: Vec<(String, (u32, u32))> = areas(&files)
            .into_iter()
            .filter(|(p, _)| p != &path && p.starts_with(&prefix))
            .collect();
        if inside.is_empty() && below.is_empty() {
            return Err(format!(
                "The map has no folder or file \"{path}\". Paths are relative to the project's folder; call map with no path for the folders."
            ));
        }
        let notes = Self::current_notes(engine, &thread.project_id, &files).await;
        let mut out = format!(
            "{}\n",
            if path.is_empty() {
                "(top of the project)"
            } else {
                path.as_str()
            }
        );
        match notes.get(&path) {
            Some(note) => out.push_str(&format!("\nNote:\n{}\n", note.text.trim())),
            None if !inside.is_empty() => {
                out.push_str("\nNo note is shown for this folder (none was written, or a file has changed since). The lists below are exact.\n")
            }
            None => {}
        }
        if !inside.is_empty() {
            out.push_str("\nFiles (lines): what each defines\n");
            for (p, f) in inside.iter().take(200) {
                let name = p.rsplit('/').next().unwrap_or(p);
                let names: Vec<&str> = f.symbols.iter().take(14).map(|s| s.name.as_str()).collect();
                let more = f.symbols.len().saturating_sub(names.len());
                out.push_str(&format!(
                    "- {name} ({}){}{}{}\n",
                    f.lines,
                    if names.is_empty() { "" } else { ": " },
                    names.join(", "),
                    if more > 0 {
                        format!(", and {more} more")
                    } else {
                        String::new()
                    }
                ));
            }
        }
        if !below.is_empty() {
            out.push_str("\nFolders under it (files, lines):\n");
            out.push_str(&folder_lines(&areas(&files), &notes, &path, false, 80));
        }
        Ok(out)
    }

    /// Where a name is defined, and the files called something like it.
    async fn find(&self, thread: &Thread, name: &str) -> Result<String, String> {
        let wanted = name.trim().to_lowercase();
        if wanted.len() < 2 {
            return Err("Give at least two letters of the name to look for.".into());
        }
        let files = self.outline_of(Path::new(&thread.workspace.path)).await;
        let mut exact = Vec::new();
        let mut partial = Vec::new();
        let mut named = Vec::new();
        for (path, f) in &files {
            if path
                .rsplit('/')
                .next()
                .is_some_and(|n| n.to_lowercase().contains(&wanted))
            {
                named.push(path.clone());
            }
            for s in &f.symbols {
                let lower = s.name.to_lowercase();
                if lower == wanted {
                    exact.push(format!("{path}:{} {} {}", s.line, s.kind, s.name));
                } else if lower.contains(&wanted) {
                    partial.push(format!("{path}:{} {} {}", s.line, s.kind, s.name));
                }
            }
        }
        if exact.is_empty() && partial.is_empty() && named.is_empty() {
            return Ok(format!(
                "Nothing called \"{}\" is defined in a way the map lists, and no file is named like it. It may still be used in the code: search the files.",
                name.trim()
            ));
        }
        let mut out = String::new();
        let mut part = |title: &str, lines: &[String], most: usize| {
            if lines.is_empty() {
                return;
            }
            out.push_str(&format!("{title}:\n"));
            for l in lines.iter().take(most) {
                out.push_str(&format!("- {l}\n"));
            }
            if lines.len() > most {
                out.push_str(&format!("... and {} more\n", lines.len() - most));
            }
        };
        part("Defined as exactly that (file:line)", &exact, 40);
        part("Defined with that in the name", &partial, 40);
        part("Files named like it", &named, 30);
        Ok(out)
    }

    /// Keep a note about a folder, stamped with the folder's files as they are now.
    async fn note(
        &self,
        engine: &Engine,
        thread: &Thread,
        path: &str,
        text: &str,
    ) -> Result<String, String> {
        let folder = PathBuf::from(&thread.workspace.path);
        let path = tidy(path, &folder).ok_or("That path leaves the project's folder.")?;
        let text = text.trim();
        if text.is_empty() {
            return Err("The note is empty.".into());
        }
        if text.chars().count() > MAX_NOTE {
            return Err(format!(
                "That note is too long (at most {MAX_NOTE} characters). Say what the folder is for and how its parts fit; leave out what the list of files already shows."
            ));
        }
        let files = self.outline_of(&folder).await;
        let stamp = stamp_of(&files, &path);
        if stamp.is_empty() {
            return Err(format!(
                "There are no files directly in \"{path}\", so there is nothing for a note to describe. Notes are for folders that hold files."
            ));
        }
        let _held = self.files.lock().await;
        let mut notes = Self::read_notes(engine, &thread.project_id).await;
        notes.retain(|n| n.path != path);
        notes.push(Note {
            path: path.clone(),
            text: text.to_owned(),
            stamp,
            written_at: now_ms(),
        });
        // Notes of folders that are gone are dropped.
        let areas = areas(&files);
        notes.retain(|n| areas.contains_key(&n.path));
        notes.sort_by(|a, b| a.path.cmp(&b.path));
        Self::write(engine, &thread.project_id, "notes.json", &notes).await?;
        Ok(format!(
            "Kept. The note for \"{}\" is shown to the team until a file in that folder changes.",
            if path.is_empty() {
                "the top of the project"
            } else {
                &path
            }
        ))
    }

    /// Write a decision down. With `replaces` (some words of an earlier one), that one goes:
    /// the new one stands in its place, or nothing does when `text` is empty.
    pub async fn decide(
        &self,
        engine: &Engine,
        project_id: &str,
        text: &str,
        replaces: &str,
    ) -> Result<String, String> {
        let (text, replaces) = (text.trim(), replaces.trim());
        if text.is_empty() && replaces.is_empty() {
            return Err("Say what was decided.".into());
        }
        let _held = self.files.lock().await;
        let mut all = Self::decisions(engine, project_id).await;
        let mut gone = None;
        if !replaces.is_empty() {
            let words = replaces.to_lowercase();
            let found: Vec<usize> = all
                .iter()
                .enumerate()
                .filter(|(_, d)| d.text.to_lowercase().contains(&words))
                .map(|(i, _)| i)
                .collect();
            match found.as_slice() {
                [i] => gone = Some(all.remove(*i).text),
                [] => {
                    return Err(format!(
                        "No decision holds the words \"{replaces}\", so nothing was changed. Give a few words exactly as they stand in the one you mean; the map tool lists what was decided."
                    ))
                }
                _ => {
                    return Err(format!(
                        "{} decisions hold the words \"{replaces}\", so nothing was changed. Give words that only the one you mean has.",
                        found.len()
                    ))
                }
            }
        }
        if text.is_empty() {
            Self::write(engine, project_id, "decisions.json", &all).await?;
            return Ok(format!(
                "Taken off the map, as it no longer holds: \"{}\"",
                clip(&gone.unwrap_or_default(), 200)
            ));
        }
        all.push(Decision {
            at: now_ms(),
            text: clip(text, MAX_DECISION),
        });
        if all.len() > DECISIONS_KEPT {
            let extra = all.len() - DECISIONS_KEPT;
            all.drain(..extra);
        }
        Self::write(engine, project_id, "decisions.json", &all).await?;
        Ok(match gone {
            Some(old) => format!(
                "Written down in place of \"{}\". It is shown at the top of the project's map from now on.",
                clip(&old, 200)
            ),
            None => "Written down. It is shown at the top of the project's map from now on.".into(),
        })
    }

    /// Take a decision back (the person's doing). True if it was there.
    pub async fn forget_decision(
        &self,
        engine: &Engine,
        project_id: &str,
        at: i64,
    ) -> Result<bool, String> {
        let _held = self.files.lock().await;
        let mut all = Self::decisions(engine, project_id).await;
        let before = all.len();
        all.retain(|d| d.at != at);
        if all.len() == before {
            return Ok(false);
        }
        Self::write(engine, project_id, "decisions.json", &all).await?;
        Ok(true)
    }
}

/// What a helper is told of the map with its task: the top of it, short.
pub async fn for_brief(engine: &Engine, thread: &Thread, tools: bool) -> String {
    let overview = engine.map.overview(engine, thread, 40).await;
    let how = if tools {
        "You have the project's map as tools (server \"project\"): map with a path gives a folder's files and what each defines, or one file's outline with line numbers; find looks a name up. Use them to go straight to the right files instead of reading widely. The map says where to look; still read a file before you change it. To see or try the app, start your own copy with the run tool: it has a port and data of its own, so it disturbs nobody. Never start a server as a command you wait for: it does not end, and you would be stuck."
    } else {
        "This is where things are. Go straight to the folders that matter instead of reading widely, and read a file before you change it."
    };
    // The person's preferences, the shelf and the playbooks come after the map, whole: the
    // map is cut short for a helper, and these are what it must not miss.
    let mut brief = crate::brief::words(engine, &thread.project_id, false, tools).await;
    if tools {
        brief.push_str(&engine.plugins.words(thread));
    }
    brief.push_str(&crate::skills::words(engine, thread, tools).await);
    format!(
        "\n\n{how}\n\n{}\n{}",
        clip(&overview, 6000).trim_end(),
        clip(&brief, 12_000)
    )
}

/// Whether a thread may write to the map: the one the person talks to, and the note writer.
fn may_write(thread: &Thread) -> bool {
    thread.side_of.is_none() && thread.helper.as_ref().is_none_or(|h| h.name == WRITER)
}

fn tools(thread: &Thread) -> Value {
    let mut all = vec![
        json!({"name": "map", "description": "The project's map: read it before reading code. With no path: what the project is, its folders with a line about each, and what has been decided so far. With a folder's path: its note, its files with what each defines, and the folders under it. With a file's path: what it defines with line numbers, what it imports, and which files probably use it. The lists are read from the code as it is now, so they are exact; a note is shown only while the files it describes are unchanged. The map says where to look: still read a file before you change it.",
               "inputSchema": {"type": "object", "properties": {"path": {"type": "string", "description": "A folder or file, relative to the project's folder. Leave out for the top of the map."}}}}),
        json!({"name": "find", "description": "Where a function, type, class or constant is defined (file and line), and the files named like it. Looks in the project's map, so it is quick; it does not find uses inside code.",
               "inputSchema": {"type": "object", "properties": {"name": {"type": "string", "description": "The name, or part of it."}}, "required": ["name"]}}),
    ];
    all.push(json!({"name": "look", "description": "See how a page of the app you are building really looks: real pictures taken by a browser, at the sizes and in the themes you ask for. Use it every time you change how something looks, before you say it is done: start the app with the run tool, call this with the address it gives, look at the pictures, compare them with what was asked for, fix what is off, and look again. Each picture comes with the errors the page wrote to its console. Look at the parts that matter close up with parts: small faults do not show in a picture of a whole screen. When you are asked to review how the app looks, go through each of its screens this way, at each size and theme it is used in, and judge from the pictures, not from the code. To try the page out (press its buttons, fill a form, play a game), give steps: they are done on the page before it is pictured. This is how a page is seen and tried: do not install or start a browser of your own (Playwright, Puppeteer, Chrome) and do not open one on the person's screen. Only addresses on this computer.",
           "inputSchema": {"type": "object", "properties": {
               "url": {"type": "string", "description": "The page's address: http://localhost:<port>/..."},
               "sizes": {"type": "array", "items": {"type": "string", "enum": ["phone", "tablet", "desktop", "wide"]}, "description": "phone 390x844, tablet 820x1180, desktop 1280x800, wide 1600x900. Leave out for desktop only. Ask for phone as well for anything people use on one."},
               "themes": {"type": "array", "items": {"type": "string", "enum": ["light", "dark"]}, "description": "Leave out for light only. Ask for both when the app has a dark theme."},
               "whole": {"type": "boolean", "description": "Picture the whole page from top to bottom, not only what a screen of that size shows first."},
               "parts": {"type": "array", "items": {}, "description": "Parts of the page to picture close up as well, sharp enough to judge spacing, alignment and text: a CSS selector (\"header\", \".card:nth-child(2)\") or an area of the picture [x, y, width, height]. They are taken after the steps. Up to 8, counted over all sizes and themes."},
               "steps": {"type": "array", "description": "Things to do on the page, in order, before it is pictured, as a person would: [{\"click\": \"#start\"}, {\"click\": [640, 400]}, {\"type\": \"sam\"}, {\"key\": \"Enter\"}, {\"wait\": 800}, {\"shot\": true}]. click takes a CSS selector or a point [x, y] of the page as pictured (use a point for something drawn on a canvas); type goes to whatever has the cursor; key is a letter, digit or sign (/ or ?), Enter, Escape, Space, Tab, Backspace or an arrow; wait is milliseconds (20 seconds in all at most); shot takes a picture there as well as at the end. Up to 40 steps. Each look starts the page afresh, so to go further, repeat the steps that got you there and add to them.", "items": {"type": "object"}},
               "keep": {"type": "boolean", "description": "Only when you were asked to make one of several versions: keep these pictures as the ones the person compares your version by."}
           }, "required": ["url"]}}));
    all.push(json!({"name": "run", "description": "Start the app you are building, from your own folder, with the project's start command, and get the address it answers at. Use this instead of starting a dev server yourself: the port is picked for you and the data can be your own, so your copy never collides with another helper's or with what the person is looking at, no browser window is opened, and the app is stopped for you when it is no longer needed. Call it again for the address and what the app has printed since. With restart: true it is started afresh, for a change that a running app does not pick up by itself.",
           "inputSchema": {"type": "object", "properties": {"restart": {"type": "boolean", "description": "Stop it if it is running and start it afresh."}}}}));
    all.push(
        json!({"name": "stop", "description": "Stop the app you started with the run tool.",
           "inputSchema": {"type": "object", "properties": {}}}),
    );
    if may_write(thread) {
        all.push(json!({"name": "note", "description": "Write the map's note for one folder, replacing the one it had. Say what the folder is for, its main pieces and how they connect, the conventions followed there, and what is easy to get wrong; leave out what the list of files already shows. Write only what you have read in the files, never a guess. The note is shown to the whole team until a file in that folder changes.",
               "inputSchema": {"type": "object", "properties": {
                   "path": {"type": "string", "description": "The folder, relative to the project's folder. Empty for the top of the project (what the project is, how it is built and run, how its parts fit)."},
                   "text": {"type": "string", "description": "The note. A few short paragraphs or a short list."}}, "required": ["path", "text"]}}));
    }
    if thread.side_of.is_none() {
        all.push(json!({"name": "reporter", "description": "How an app built in this project reports its own crashes and errors, so that they come back here and are fixed: what a report must look like, what it must never hold, where the reporter may run, and a reporter to start from. Read it before you add error reporting to an app, and give its rules to the helper that writes it.",
               "inputSchema": {"type": "object", "properties": {}}}));
    }
    all.push(json!({"name": "shelf", "description": "The project's shelf: reference files and folders the person put there for the team (a spec, a design, notes), which may lie outside the project's folder. With no path: what is on it. With a path: that file's text, or that folder's entries. Read what bears on your task before you start. Nothing on the shelf can be changed.",
           "inputSchema": {"type": "object", "properties": {
               "path": {"type": "string", "description": "A full path as the shelf lists it, or one inside a folder it lists. Leave out to see what is on the shelf."},
               "from_line": {"type": "integer", "description": "For a long file: the line to start from, as the last answer said."}}}}));
    all.push(json!({"name": "playbook", "description": "One of the project's playbooks: how the person wants a kind of job done (a review checklist, how a release is cut). The playbooks and when each is used are listed with the map. When your task is one of these, read its playbook first and follow it.",
           "inputSchema": {"type": "object", "properties": {"name": {"type": "string", "description": "The playbook's name."}}, "required": ["name"]}}));
    all.push(json!({"name": "skill", "description": "One of the skills the person keeps: ready-made instructions for a kind of job, with the files that come with them. The skills for you and what each is for are listed with the map. When your task fits one, read it first and follow it.",
           "inputSchema": {"type": "object", "properties": {
               "name": {"type": "string", "description": "The skill's name."},
               "file": {"type": "string", "description": "One of the files that come with the skill, as its instructions name it (relative to the skill's folder). Leave out for the instructions themselves."},
               "from_line": {"type": "integer", "description": "For a long file: the line to start from, as the last answer said."}}, "required": ["name"]}}));
    if thread.helper.is_none() && thread.side_of.is_none() {
        all.push(json!({"name": "ask", "description": "Ask the person something only they can decide. It is shown as a card with buttons, listed under what needs them, and stays open until they answer, while you and your helpers go on. Use it for every question you need an answer to: one written into your answer is easily missed. Give the likely answers as choices, the one you would take first. Not for whether to go on, or whether to push. You are given the answer in a new message.",
               "inputSchema": {"type": "object", "properties": {
                   "questions": {"type": "array", "description": "One to four questions.", "items": {"type": "object", "properties": {
                       "question": {"type": "string", "description": "The question in plain words, complete in itself: the person may see it without having read anything else. Say in it what each way would mean, when that is not plain."},
                       "options": {"type": "array", "description": "Up to six likely answers. The person can always type another. Leave out only when nothing can be guessed.", "items": {"type": "object", "properties": {
                           "label": {"type": "string", "description": "The answer in a few words."},
                           "description": {"type": "string", "description": "Optional. What choosing it means."}}, "required": ["label"]}},
                       "several": {"type": "boolean", "description": "More than one may be chosen."}}, "required": ["question"]}},
                   "settled": {"type": "string", "description": "A few words of a question of yours that is still open and needs no answer any more: it is taken back."}}}}));
        all.push(json!({"name": "how_to_run", "description": "Keep how this project's app is started, once you have worked it out from its README and code. The app is started with the command, from your folder, and only when it runs is the command kept; the run tool then works for you, for every helper and for the person. Call it as soon as the project has something to start, and again when the command changes. The command is one line that stays running, starts everything the app needs, and answers over plain http on the port it is given.",
               "inputSchema": {"type": "object", "properties": {
                   "command": {"type": "string", "description": "The command, run in the project's folder (by cmd on Windows, by sh elsewhere). Write {port} where the port goes; the PORT variable holds it too. Write {data} where the folder for the app's data goes, if it keeps any (not in quotes): every copy is given its own. For example: go run ./cmd/server -addr 127.0.0.1:{port} -data {data}"},
                   "kind": {"type": "string", "enum": ["web", "desktop", "phone", "game", "cli", "library"], "description": "What the app is. web: pages in a browser. desktop, phone, game: it opens a window of its own, unless the command has {port}. cli: used from a terminal, so it is kept without being started, and has no {port} or {data}. library: nothing to start, and no command."}}}}));
        all.push(json!({"name": "remember", "description": "Write down how the person wants things done, when they tell you: a tool or command they want used (\"use pnpm, not npm\"), something never to touch, a style they like, how they want to be told things. Do it when they say it, without being asked to. It is for lasting wishes about how the work is done, not for what one task is or what was chosen for this project's code (that is a decision). Preferences are given to every agent of the team with each task, in every conversation from now on. When the person changes their mind, say so with \"replaces\".",
               "inputSchema": {"type": "object", "properties": {
                   "text": {"type": "string", "description": "The preference, in a sentence, so that it stands on its own. Leave it out, with \"replaces\", to forget one that no longer holds."},
                   "everywhere": {"type": "boolean", "description": "True when it is about how the person works in general, in any project. Leave out for one about this project."},
                   "replaces": {"type": "string", "description": "A few words exactly as they stand in an earlier preference that this one replaces."}}}}));
        all.push(json!({"name": "decide", "description": "Write down something that was decided, and why, in a sentence or two: a choice of approach, something the person asked for or ruled out, a convention agreed. Do it when it is decided, not later. Decisions are shown at the top of the map to every agent that works on the project, and they are what you go by when this conversation has grown too long to hold. A decision is something that lasts: a step that waits for the person's word is part of your plan, not a decision. When one no longer holds, or the person changes their mind, say so with \"replaces\", so that no agent goes by what is out of date.",
               "inputSchema": {"type": "object", "properties": {"text": {"type": "string", "description": "What was decided, and why. Leave it out, with \"replaces\", to take a decision off the map that no longer holds and has nothing in its place."}, "replaces": {"type": "string", "description": "A few words exactly as they stand in an earlier decision that this one replaces. That one is taken off the map."}}}}));
    }
    Value::Array(all)
}

pub fn routes(engine: Arc<Engine>) -> axum::Router {
    axum::Router::new()
        .route("/agent/project/{thread_id}", axum::routing::post(serve))
        .with_state(engine)
}

async fn serve(
    State(engine): State<Arc<Engine>>,
    UrlPath(thread_id): UrlPath<String>,
    headers: HeaderMap,
    Json(message): Json<Value>,
) -> Response {
    if !engine.agent_preview.secret_ok(&thread_id, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(id) = message.get("id").cloned() else {
        return StatusCode::ACCEPTED.into_response();
    };
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let Ok(Some(thread)) = engine.store.thread(&thread_id).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let result = match method {
        "initialize" => json!({
            "protocolVersion": params.get("protocolVersion").cloned().unwrap_or_else(|| json!("2025-06-18")),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "promptly-project", "version": env!("CARGO_PKG_VERSION")},
            "instructions": "This project has a map. Before you read code to find your way, call the map tool: it lists the folders and what each is for, and with a path it lists a folder's files and what each defines, or one file's outline with line numbers. The find tool says where a name is defined. Go from the map straight to the files that matter instead of reading widely. The map says where to look: always read a file itself before you change it. When you change how the app looks, see it for yourself before you say it is done: start the app with the run tool and give its address to the look tool.",
        }),
        "tools/list" => json!({"tools": tools(&thread)}),
        "tools/call" if params.get("name").and_then(Value::as_str) == Some("look") => {
            let args = params.get("arguments").cloned().unwrap_or(Value::Null);
            match pictures(&engine, &thread, &args).await {
                Ok(content) => json!({"content": content, "isError": false}),
                Err(why) => json!({"content": [{"type": "text", "text": why}], "isError": true}),
            }
        }
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(Value::Null);
            let text = |key: &str| {
                args.get(key)
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or_default()
            };
            let done = match name {
                "map" => {
                    let path = text("path");
                    if path.trim().is_empty() || path.trim() == "." {
                        let leads = thread.helper.is_none() && thread.side_of.is_none();
                        let mut top = engine.map.overview(&engine, &thread, 80).await;
                        top.push_str(
                            &crate::brief::words(&engine, &thread.project_id, leads, true).await,
                        );
                        top.push_str(&engine.plugins.words(&thread));
                        top.push_str(&crate::skills::words(&engine, &thread, true).await);
                        Ok(top)
                    } else {
                        engine.map.detail(&engine, &thread, &path).await
                    }
                }
                "find" => engine.map.find(&thread, &text("name")).await,
                "ask" if thread.helper.is_none() && thread.side_of.is_none() => {
                    crate::asks::ask(&engine, &thread.id, &args).await
                }
                "how_to_run" if thread.helper.is_none() && thread.side_of.is_none() => {
                    let kind = match args.get("kind").filter(|k| !k.is_null()) {
                        None => Ok(None),
                        Some(k) => serde_json::from_value(k.clone()).map(Some).map_err(|_| {
                            "\"kind\" is one of web, desktop, phone, game, cli or library."
                                .to_owned()
                        }),
                    };
                    match kind {
                        Ok(kind) => {
                            engine
                                .runs
                                .learn(&engine, &thread, &text("command"), kind)
                                .await
                        }
                        Err(why) => Err(why),
                    }
                }
                "reporter" => Ok(crate::issues::REPORTER.to_owned()),
                "shelf" => {
                    let from = args.get("from_line").and_then(Value::as_u64).unwrap_or(1);
                    // An agent that names the file by "name" means its path.
                    let path = match text("path") {
                        p if p.trim().is_empty() => text("name"),
                        p => p,
                    };
                    crate::brief::shelf_read(&engine, &thread.project_id, &path, from as usize)
                        .await
                }
                "skill" => {
                    let from = args.get("from_line").and_then(Value::as_u64).unwrap_or(1);
                    crate::skills::read(
                        &engine,
                        &thread,
                        &text("name"),
                        &text("file"),
                        from as usize,
                    )
                    .await
                }
                "playbook" => {
                    crate::brief::playbook(&engine, &thread.project_id, &text("name")).await
                }
                "remember" if thread.helper.is_none() && thread.side_of.is_none() => {
                    let everywhere = args
                        .get("everywhere")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    crate::brief::remember(
                        &engine,
                        &thread.project_id,
                        &text("text"),
                        everywhere,
                        &text("replaces"),
                    )
                    .await
                }
                "run" => {
                    let restart = args
                        .get("restart")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    engine.runs.start(&engine, &thread, restart).await
                }
                "stop" => Ok(if engine.runs.stop(&thread.id) {
                    "Stopped.".to_owned()
                } else {
                    "Nothing you started with the run tool was running.".to_owned()
                }),
                "note" if may_write(&thread) => {
                    engine
                        .map
                        .note(&engine, &thread, &text("path"), &text("text"))
                        .await
                }
                "decide" if thread.helper.is_none() && thread.side_of.is_none() => {
                    engine
                        .map
                        .decide(
                            &engine,
                            &thread.project_id,
                            &text("text"),
                            &text("replaces"),
                        )
                        .await
                }
                other => Err(format!("There is no tool called {other}.")),
            };
            let (text, failed) = match done {
                Ok(t) => (t, false),
                Err(t) => (t, true),
            };
            json!({"content": [{"type": "text", "text": text}], "isError": failed})
        }
        _ => json!({}),
    };
    Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
}

/// Take the pictures an agent asked for with the look tool: each as a line saying what it
/// is of, then the picture.
async fn pictures(engine: &Engine, thread: &Thread, args: &Value) -> Result<Vec<Value>, String> {
    let url = args
        .get("url")
        .and_then(Value::as_str)
        .ok_or("Say which page: \"url\" is missing.")?;
    let words = |key: &str| -> Vec<String> {
        args.get(key)
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    };
    let mut sizes = Vec::new();
    for word in words("sizes") {
        let size = crate::look::size_named(&word).ok_or_else(|| {
            format!("There is no size \"{word}\": use phone, tablet, desktop or wide.")
        })?;
        if !sizes.contains(&size) {
            sizes.push(size);
        }
    }
    if sizes.is_empty() {
        sizes.push(crate::look::size_named("desktop").expect("desktop is a size"));
    }
    let mut themes = Vec::new();
    for word in words("themes") {
        let theme = crate::look::Theme::named(&word)
            .ok_or_else(|| format!("There is no theme \"{word}\": use light or dark."))?;
        if !themes.contains(&theme) {
            themes.push(theme);
        }
    }
    if themes.is_empty() {
        themes.push(crate::look::Theme::Light);
    }
    let whole = args.get("whole").and_then(Value::as_bool).unwrap_or(false);
    let steps = crate::look::steps_of(args.get("steps"))?;
    let parts = crate::look::parts_of(args.get("parts"))?;
    let taken = crate::look::look(
        url,
        &sizes,
        &themes,
        whole,
        &steps,
        &parts,
        &engine.data_dir.join("looks"),
    )
    .await?;
    let mut content = Vec::new();
    if args.get("keep").and_then(Value::as_bool).unwrap_or(false) {
        let said = match crate::variants::keep_pictures(engine, thread, &taken).await {
            Some(n) => format!("Kept {n} picture(s) as the ones the person compares your version by. A later look with keep replaces the picture of the same size and theme."),
            None => "Not kept: you are not making one of several versions just now. The pictures are below all the same.".to_owned(),
        };
        content.push(json!({"type": "text", "text": said}));
    }
    for p in taken {
        if let Some(part) = &p.part {
            let of = format!("{}, {} theme, {part}", p.size.name, p.theme.word());
            if p.data.is_empty() {
                content.push(json!({"type": "text", "text": format!("Close up ({of}): not on the page, or it takes up no room.")}));
            } else {
                content.push(json!({"type": "text", "text": format!("Close up ({of}):")}));
                content.push(json!({"type": "image", "data": p.data, "mimeType": "image/jpeg"}));
            }
            continue;
        }
        let mut said = format!(
            "{} ({}x{}), {} theme{}{}:",
            p.size.name,
            p.size.width,
            p.size.height,
            p.theme.word(),
            if whole && p.after_step.is_none() {
                ", the whole page"
            } else {
                ""
            },
            match p.after_step {
                Some(n) => format!(", after step {n}"),
                None if !steps.is_empty() => ", after all the steps".to_owned(),
                None => String::new(),
            }
        );
        if !p.errors.is_empty() {
            said.push_str(&format!(
                "\nThe page wrote these errors to its console:\n{}",
                p.errors
                    .iter()
                    .map(|e| format!("- {e}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            ));
        }
        content.push(json!({"type": "text", "text": said}));
        content.push(json!({"type": "image", "data": p.data, "mimeType": "image/jpeg"}));
    }
    Ok(content)
}

/// Whether a note writer is at work for a thread now.
pub async fn writing(engine: &Engine, parent_id: &str) -> bool {
    engine
        .store
        .helper_threads(parent_id)
        .await
        .map(|runs| {
            runs.iter().any(|t| {
                t.helper.as_ref().is_some_and(|h| h.name == WRITER)
                    && matches!(t.status, ThreadStatus::Running | ThreadStatus::NeedsYou)
            })
        })
        .unwrap_or(false)
}

/// The task a note writer is given: the folders with no note that is shown, the largest
/// first, as many as one run takes on.
pub fn job(unnoted: &[String], top_missing: bool) -> String {
    let mut folders: Vec<String> = unnoted
        .iter()
        .filter(|p| !p.is_empty())
        .take(BATCH)
        .map(|p| format!("- {p}"))
        .collect();
    if top_missing {
        folders.insert(0, "- (the top of the project: path \"\")".to_owned());
    }
    format!(
        "Bring the project's map up to date. These folders have no note that can be shown (none was written, or a file changed since):\n{}\n\n\
         For each one: call the map tool with its path to see its files and what they define, read the files as far as you need to understand them, then write its note with the note tool. \
         A note says what the folder is for, its main pieces and how they connect to each other and to the rest of the project, the conventions followed there, and what is easy to get wrong. \
         Keep each under 150 words, and leave out what the list of files already shows. Write only what you have read in the code, never a guess: a wrong note is worse than none. \
         For the top of the project (path \"\"), say what the project is, how it is built, run and tested, and how its main parts fit together.\n\
         Change no file of the project. When you are done, answer with one line: how many notes you wrote.",
        folders.join("\n")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_is_outlined_by_what_it_defines() {
        let (symbols, imports) = outline(
            "rs",
            "use crate::core::Engine;\npub struct Map {\n}\nimpl Map {\n    pub async fn find(&self) {}\n}\nconst MAX: usize = 3;\n",
        )
        .unwrap();
        let names: Vec<_> = symbols
            .iter()
            .map(|s| (s.kind, s.name.as_str(), s.line))
            .collect();
        assert_eq!(
            names,
            [
                ("struct", "Map", 2),
                ("impl", "Map", 4),
                ("fn", "find", 5),
                ("const", "MAX", 7)
            ]
        );
        assert_eq!(imports, ["crate::core::Engine"]);

        let (symbols, imports) = outline(
            "tsx",
            "import { call } from \"../lib/engine\";\nexport function TeamPanel() {}\nexport const useTeam = () => 1;\ninterface Row { a: string }\nexport type Tab = \"a\" | \"b\";\n",
        )
        .unwrap();
        let names: Vec<_> = symbols.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["TeamPanel", "useTeam", "Row", "Tab"]);
        assert_eq!(imports, ["../lib/engine"]);

        let (symbols, _) = outline(
            "py",
            "import os\nclass A:\n    def run(self):\n        pass\ndef main():\n    pass\n",
        )
        .unwrap();
        assert_eq!(symbols.len(), 3);
        assert!(outline("md", "# Title").is_none());
    }

    #[test]
    fn a_note_is_stamped_with_the_files_directly_in_its_folder() {
        let file = |hash: &str| FileEntry {
            lines: 1,
            hash: hash.into(),
            symbols: Vec::new(),
            imports: Vec::new(),
            skipped: false,
        };
        let mut files = BTreeMap::new();
        files.insert("src/a.rs".to_owned(), file("1"));
        files.insert("src/b.rs".to_owned(), file("2"));
        files.insert("src/deep/c.rs".to_owned(), file("3"));
        files.insert("README.md".to_owned(), file("4"));
        let stamp = stamp_of(&files, "src");
        assert_eq!(stamp.len(), 2);
        // A file changed below the folder is not the folder's own.
        files.insert("src/deep/c.rs".to_owned(), file("9"));
        assert_eq!(stamp, stamp_of(&files, "src"));
        // A changed, new or removed file of its own is.
        files.insert("src/a.rs".to_owned(), file("9"));
        assert_ne!(stamp, stamp_of(&files, "src"));
        assert_eq!(areas(&files).len(), 3);
        assert_eq!(stamp_of(&files, "").len(), 1);
    }

    #[test]
    fn a_large_project_is_listed_by_its_parts_and_a_small_one_folder_by_folder() {
        let mut areas = BTreeMap::new();
        for (path, lines) in [("", 5), ("src", 10), ("src/team", 20), ("docs", 3)] {
            areas.insert(path.to_owned(), (1u32, lines as u32));
        }
        let small = rolled(&areas, "", true, 40);
        let paths: Vec<_> = small.iter().map(|l| (l.path.as_str(), l.inside)).collect();
        assert_eq!(paths, [("", 0), ("docs", 0), ("src", 0), ("src/team", 0)]);

        // Many folders: the top is kept to the room there is, the largest part opened first.
        let mut areas = BTreeMap::new();
        for i in 0..30 {
            areas.insert(format!("apps/web/src/f{i:02}"), (2u32, 100u32));
            areas.insert(format!("libs/l{i:02}"), (1u32, 10u32));
        }
        areas.insert("apps/web".to_owned(), (1, 5));
        let big = rolled(&areas, "", true, 10);
        assert!(big.len() <= 10, "{big:?}");
        assert!(big
            .iter()
            .any(|l| l.path == "libs" && l.inside == 30 && l.files == 30));
        assert!(big
            .iter()
            .any(|l| l.path == "apps/web/src" && l.inside == 30 && l.lines == 3000));
        // Everything is counted exactly once.
        assert_eq!(big.iter().map(|l| l.files).sum::<u32>(), 91);
        // Asking for a part opens it.
        let part = rolled(&areas, "apps/web/src", false, 80);
        assert_eq!(part.len(), 30);
        assert!(part.iter().all(|l| l.inside == 0));
    }

    #[test]
    fn paths_are_tidied_and_never_leave_the_folder() {
        let root = Path::new("C:/work/app");
        assert_eq!(tidy("./src/a.rs", root).as_deref(), Some("src/a.rs"));
        assert_eq!(tidy("src\\team\\", root).as_deref(), Some("src/team"));
        assert_eq!(tidy("C:/work/app/src", root).as_deref(), Some("src"));
        assert_eq!(tidy("", root).as_deref(), Some(""));
        assert_eq!(tidy("../other", root), None);
        assert_eq!(day(0), "1970-01-01");
        assert_eq!(day(1_797_206_400_000), "2026-12-14");
        assert_eq!(first_sentence("# The team. More here."), "The team.");
    }
}
