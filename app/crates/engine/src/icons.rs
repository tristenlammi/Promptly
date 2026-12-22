//! A project's own icon, found in its files, so that it can be told from the others at a
//! glance.
//!
//! Nobody has to choose it: the folder is looked through for what a project calls its icon
//! (a favicon, an app icon, a logo that is about square), and the best of them is taken. The
//! file is looked at again all the time and the folder now and then, so that a new icon shows
//! by itself.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use base64::Engine as _;
use regex::Regex;

use crate::core::Engine;

/// How often the files in use are looked at, and every how many of those times the folders.
const EVERY: Duration = Duration::from_secs(20);
const FOLDERS_EVERY: u32 = 15;
const MOST_BYTES: u64 = 1024 * 1024;
const MOST_ENTRIES: usize = 30_000;
const DEEPEST: usize = 7;

/// Folders whose pictures are not the project's own mark.
const NOT_IN: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "vendor",
    "venv",
    "coverage",
    "tests",
    "test",
    "__tests__",
    "fixtures",
    "examples",
    "example",
    "samples",
    "docs",
    "worktrees",
    "pods",
    "deps",
    "third_party",
];

#[derive(Debug, Clone, PartialEq)]
struct Found {
    file: PathBuf,
    /// Changes whenever the picture does.
    version: String,
}

#[derive(Default)]
pub struct Icons {
    /// By project. Not there: not looked for yet.
    known: Mutex<HashMap<String, Option<Found>>>,
}

impl Icons {
    fn get(&self, project_id: &str) -> Option<Option<Found>> {
        let known = self.known.lock().unwrap_or_else(|p| p.into_inner());
        known.get(project_id).cloned()
    }

    pub fn version(&self, project_id: &str) -> Option<String> {
        self.get(project_id).flatten().map(|f| f.version)
    }

    /// Answers whether this is news.
    fn put(&self, project_id: &str, found: Option<Found>) -> bool {
        let mut known = self.known.lock().unwrap_or_else(|p| p.into_inner());
        let was = known
            .insert(project_id.to_owned(), found.clone())
            .flatten()
            .map(|f| f.version);
        was != found.map(|f| f.version)
    }
}

/// Look now and then, for as long as the engine lives.
pub fn watch(engine: &Arc<Engine>) {
    let engine = Arc::downgrade(engine);
    tokio::spawn(async move {
        let mut round: u32 = 0;
        loop {
            let Some(engine) = engine.upgrade() else {
                return;
            };
            let mut news = false;
            for project in engine.store.projects().await.unwrap_or_default() {
                news |= look(&engine, &project.id, &project.path, round == 0).await;
            }
            if news {
                engine.emit_projects().await;
            }
            drop(engine);
            round = (round + 1) % FOLDERS_EVERY;
            tokio::time::sleep(EVERY).await;
        }
    });
}

/// Look for a project's icon: in the whole folder, or (not `whole`) only at the file that is
/// in use. Answers whether it is another one than before.
pub async fn look(engine: &Engine, project_id: &str, folder: &str, whole: bool) -> bool {
    let was = engine.icons.get(project_id);
    let folder = PathBuf::from(folder);
    let found = tokio::task::spawn_blocking(move || match was {
        Some(None) if !whole => None,
        Some(Some(f)) if !whole => stamp(&f.file).or_else(|| find(&folder)),
        // A drive that is not plugged in just now does not take the icon away.
        Some(Some(f)) if !folder.is_dir() => Some(f),
        _ => find(&folder),
    })
    .await;
    match found {
        Ok(found) => engine.icons.put(project_id, found),
        Err(_) => false,
    }
}

/// The picture in use, as an address a page can show.
pub async fn picture(engine: &Engine, project_id: &str) -> Option<(String, String)> {
    let found = engine.icons.get(project_id).flatten()?;
    let bytes = tokio::fs::read(&found.file).await.ok()?;
    let kind = kind_of(&bytes).filter(|_| bytes.len() as u64 <= MOST_BYTES)?;
    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some((found.version, format!("data:{kind};base64,{data}")))
}

fn stamp(file: &Path) -> Option<Found> {
    let meta = std::fs::metadata(file).ok().filter(|m| m.is_file())?;
    if meta.len() == 0 || meta.len() > MOST_BYTES {
        return None;
    }
    let changed = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut name: u32 = 0;
    for b in file.to_string_lossy().bytes() {
        name = name.wrapping_mul(31).wrapping_add(u32::from(b));
    }
    Some(Found {
        file: file.to_owned(),
        version: format!("{name:x}-{changed:x}-{:x}", meta.len()),
    })
}

/// What kind of picture it is, by what is in it and not by its name.
fn kind_of(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.starts_with(&[0, 0, 1, 0]) {
        return Some("image/x-icon");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        return Some("image/webp");
    }
    let start = String::from_utf8_lossy(&bytes[..bytes.len().min(2048)]);
    let text = start.trim_start_matches('\u{feff}').trim_start();
    (text.starts_with('<') && text.contains("<svg")).then_some("image/svg+xml")
}

/// Width and height, where they can be read off the file.
fn size_of(bytes: &[u8], kind: &str) -> Option<(f64, f64)> {
    match kind {
        "image/png" => {
            let at = |i: usize| {
                bytes
                    .get(i..i + 4)
                    .and_then(|b| b.try_into().ok())
                    .map(|b| f64::from(u32::from_be_bytes(b)))
            };
            Some((at(16)?, at(20)?))
        }
        "image/x-icon" => {
            let many = usize::from(*bytes.get(4)?);
            let side = |b: u8| if b == 0 { 256.0 } else { f64::from(b) };
            (0..many)
                .filter_map(|i| {
                    Some((side(*bytes.get(6 + i * 16)?), side(*bytes.get(7 + i * 16)?)))
                })
                .max_by(|a, b| a.0.total_cmp(&b.0))
        }
        "image/svg+xml" => {
            static BOX: LazyLock<Regex> = LazyLock::new(|| {
                Regex::new(
                    r#"viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)"#,
                )
                .expect("a fixed pattern")
            });
            let text = String::from_utf8_lossy(bytes);
            let m = BOX.captures(&text)?;
            Some((m[1].parse().ok()?, m[2].parse().ok()?))
        }
        _ => None,
    }
}

/// How much a file's name says that it is the project's icon. `None`: nothing.
fn name_score(stem: &str, folder: &str, project: &str) -> Option<i32> {
    static ICON: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(app|application|main|web)?[-_ ]?icon([-_@ ]?\d+(x\d+)?)?(@\dx)?$")
            .expect("a fixed pattern")
    });
    static TOUCH: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(apple[-_]touch[-_]icon|android[-_]chrome|pwa|maskable)([-_]?(icon|precomposed|maskable|\d+(x\d+)?))*$")
            .expect("a fixed pattern")
    });
    static FAVICON: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^favicon([-_]?\d+(x\d+)?)?$").expect("a fixed pattern"));
    static LOGO: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^logo[-_]?(mark|icon|square|small|\d+(x\d+)?)?$").expect("a fixed pattern")
    });
    static SIDES: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(\d+)x(\d+)(@2x)?$").expect("a fixed pattern"));
    let stem = stem.to_lowercase();
    if ICON.is_match(&stem) {
        return Some(100);
    }
    if TOUCH.is_match(&stem) {
        return Some(96);
    }
    if FAVICON.is_match(&stem) {
        return Some(92);
    }
    if stem == "ic_launcher" {
        return Some(82);
    }
    if folder == "icons" && SIDES.is_match(&stem) {
        return Some(88);
    }
    if LOGO.is_match(&stem) {
        return Some(80);
    }
    // `promptly.svg`, `promptly-logo.png` in the project "Promptly".
    let plain = |s: &str| -> String {
        s.chars()
            .filter(|c| c.is_alphanumeric())
            .collect::<String>()
            .to_lowercase()
    };
    let (stem, project) = (plain(&stem), plain(project));
    let own = !project.is_empty()
        && stem
            .strip_prefix(&project)
            .is_some_and(|rest| ["", "icon", "logo", "mark", "appicon"].contains(&rest));
    own.then_some(84)
}

/// The addresses of the icons a page names.
fn named_in(html: &str) -> Vec<String> {
    static LINK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)<link\b[^>]*>").expect("a fixed pattern"));
    static REL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)\brel\s*=\s*["'][^"']*\bicon\b[^"']*["']"#).expect("a fixed pattern")
    });
    static HREF: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)\bhref\s*=\s*["']([^"']+)["']"#).expect("a fixed pattern")
    });
    LINK.find_iter(html)
        .filter(|m| REL.is_match(m.as_str()))
        .filter_map(|m| HREF.captures(m.as_str()).map(|c| c[1].to_owned()))
        .filter(|h| !h.contains(':') && !h.starts_with("//") && !h.contains('%'))
        .map(|h| h.split(['?', '#']).next().unwrap_or("").to_owned())
        .collect()
}

/// The marks of the tools a project is begun with, not its own.
fn from_a_template(file: &Path) -> bool {
    let name = file
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    [
        "vite.svg",
        "react.svg",
        "next.svg",
        "vercel.svg",
        "tauri.svg",
    ]
    .contains(&name.as_str())
}

/// The best icon in a project's folder.
fn find(folder: &Path) -> Option<Found> {
    let project = folder
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut found: Vec<(i32, PathBuf)> = Vec::new();
    let walk = ignore::WalkBuilder::new(folder)
        .max_depth(Some(DEEPEST))
        .follow_links(false)
        .filter_entry(|e| {
            let dir = e.file_type().is_some_and(|t| t.is_dir());
            let name = e.file_name().to_string_lossy().to_lowercase();
            e.depth() == 0 || !dir || !NOT_IN.contains(&name.as_str())
        })
        .build();
    for entry in walk.take(MOST_ENTRIES).flatten() {
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let path = entry.path();
        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        // Closer to the top is more likely the whole project's.
        let deep = 3 * entry.depth() as i32;
        if ext == "html" && path.file_stem().is_some_and(|s| s == "index") && entry.depth() <= 5 {
            let small = entry.metadata().is_ok_and(|m| m.len() < 256 * 1024);
            let (Some(dir), true) = (path.parent(), small) else {
                continue;
            };
            let html = std::fs::read_to_string(path).unwrap_or_default();
            for href in named_in(&html) {
                let href = href.trim_start_matches(['/', '.']);
                for base in ["public", "static", ""] {
                    let file = dir.join(base).join(href);
                    let inside = !href.split(['/', '\\']).any(|p| p == "..");
                    if inside && file.is_file() {
                        found.push((98 - deep, file));
                        break;
                    }
                }
            }
            continue;
        }
        if !["svg", "png", "ico", "webp", "jpg", "jpeg"].contains(&ext.as_str()) {
            continue;
        }
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let parent = path
            .parent()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if let Some(score) = name_score(&stem, &parent, &project) {
            found.push((score - deep, path.to_owned()));
        }
    }
    let mut best: Option<(i32, Found)> = None;
    // Only as many as could still be it are opened.
    found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    for (score, file) in found.into_iter().take(60) {
        if from_a_template(&file) {
            continue;
        }
        let Some(stamp) = stamp(&file) else { continue };
        let Ok(bytes) = std::fs::read(&file) else {
            continue;
        };
        let Some(kind) = kind_of(&bytes) else {
            continue;
        };
        let size = size_of(&bytes, kind);
        // A word written out is no icon.
        if size.is_some_and(|(w, h)| w <= 0.0 || h <= 0.0 || w / h > 1.35 || h / w > 1.35) {
            continue;
        }
        let looks = match (kind, size) {
            ("image/svg+xml", _) => 6,
            (_, Some((w, _))) if w < 32.0 => -15,
            (_, Some((w, _))) if w < 64.0 => -4,
            (_, Some((w, _))) if w > 600.0 => 2,
            _ => 4,
        };
        let score = score + looks;
        if best.as_ref().is_none_or(|(b, _)| score > *b) {
            best = Some((score, stamp));
        }
    }
    best.map(|(_, f)| f)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(side: u32, high: u32) -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        b.extend(side.to_be_bytes());
        b.extend(high.to_be_bytes());
        b
    }

    #[test]
    fn the_projects_own_icon_is_found_and_not_another_picture() {
        let tmp = tempfile::tempdir().unwrap();
        let put = |name: &str, bytes: &[u8]| {
            let file = tmp.path().join(name);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, bytes).unwrap();
        };
        let now = || {
            find(tmp.path()).map(|f| {
                let short = f.file.strip_prefix(tmp.path()).unwrap().to_string_lossy();
                short.replace('\\', "/")
            })
        };
        assert_eq!(now(), None);
        // Pictures that are something else: a button's, a dependency's, a word, not a picture.
        put("src/icon-close.svg", b"<svg viewBox='0 0 24 24'/>");
        put("node_modules/x/icon.png", &png(256, 256));
        put("logo.png", &png(900, 200));
        put("icon.png", b"PASSWORD=1");
        put("public/vite.svg", b"<svg viewBox='0 0 24 24'/>");
        put("index.html", b"<link rel=\"icon\" href=\"/vite.svg\">");
        assert_eq!(now(), None);
        put("web/public/favicon.ico", &[0, 0, 1, 0, 1, 0, 16, 16]);
        assert_eq!(now().as_deref(), Some("web/public/favicon.ico"));
        put("web/public/icon-512.png", &png(512, 512));
        assert_eq!(now().as_deref(), Some("web/public/icon-512.png"));
        // What the page itself names, whatever it is called.
        put(
            "public/brand/mark.svg",
            b"<?xml version='1.0'?><svg viewBox=\"0 0 64 64\"/>",
        );
        put(
            "index.html",
            b"<link href='/brand/mark.svg?v=2' type='image/svg+xml' rel='shortcut icon'>",
        );
        assert_eq!(now().as_deref(), Some("public/brand/mark.svg"));

        let file = tmp.path().join("public/brand/mark.svg");
        let before = stamp(&file).unwrap();
        std::fs::write(&file, b"<svg viewBox=\"0 0 64 64\"><g/></svg>").unwrap();
        assert_ne!(stamp(&file).unwrap().version, before.version);
    }

    /// `PP_ICON_FOLDERS=<folder;folder> cargo test ... -- --ignored`: what is found in real ones.
    #[test]
    #[ignore]
    fn the_icons_of_real_folders() {
        for folder in std::env::var("PP_ICON_FOLDERS")
            .unwrap_or_default()
            .split(';')
        {
            let started = std::time::Instant::now();
            let found = find(Path::new(folder)).map(|f| f.file);
            println!("{folder}: {found:?} in {:?}", started.elapsed());
        }
    }
}
