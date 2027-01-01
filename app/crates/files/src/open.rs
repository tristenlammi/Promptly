//! `files.open`: show a path in the file manager, open it with the system's program, or
//! open it in the person's editor.
//!
//! What to run is worked out by pure functions ([`editor_command`], [`reveal_command`],
//! [`default_command`]) so it is tested without starting anything. Every argument is its
//! own argv entry; no shell is involved. The started program is detached and never waited
//! on.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use pp_protocol::api::files::FilesOpenParams;
use pp_protocol::{ApiError, Empty};
use pp_rpc::paths;

use crate::{blocking, State};

/// A program and its arguments.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    /// Passed to Windows without its usual quoting (only the Explorer `/select,` form).
    pub raw_args: Vec<String>,
}

impl Launch {
    fn new(program: &str, args: Vec<String>) -> Self {
        Self {
            program: program.to_owned(),
            args,
            raw_args: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Windows,
    Mac,
    Unix,
}

impl Platform {
    pub const fn current() -> Self {
        if cfg!(windows) {
            Platform::Windows
        } else if cfg!(target_os = "macos") {
            Platform::Mac
        } else {
            Platform::Unix
        }
    }
}

/// `file:line`, or just `file` with no line.
fn at_line(file: &str, line: Option<u32>) -> String {
    match line {
        Some(l) if l > 0 => format!("{file}:{l}"),
        _ => file.to_owned(),
    }
}

/// How to start the editor named in settings with `file` (at `line`).
///
/// Known names: `vscode`, `cursor`, `windsurf`, `zed`, `sublime`, and the JetBrains
/// launchers (`idea`, `webstorm`, `pycharm`, `phpstorm`, `rubymine`, `goland`, `clion`,
/// `rider`). Anything else is a command line, split into arguments (quotes group words;
/// no shell), where `{file}` and `{line}` stand for the path and the line number; without
/// `{file}` the path is added as the last argument.
pub fn editor_command(editor: &str, file: &Path, line: Option<u32>) -> Result<Launch, String> {
    let file_s = file.to_string_lossy().into_owned();
    let name = editor.trim();
    if name.is_empty() {
        return Err("No editor is chosen yet. Pick one in Settings.".into());
    }
    let launch = match name.to_ascii_lowercase().as_str() {
        "vscode" | "code" => Launch::new("code", vec!["-g".into(), at_line(&file_s, line)]),
        "cursor" => Launch::new("cursor", vec!["-g".into(), at_line(&file_s, line)]),
        "windsurf" => Launch::new("windsurf", vec!["-g".into(), at_line(&file_s, line)]),
        "zed" => Launch::new("zed", vec![at_line(&file_s, line)]),
        "sublime" | "subl" => Launch::new("subl", vec![at_line(&file_s, line)]),
        jetbrains @ ("idea" | "webstorm" | "pycharm" | "phpstorm" | "rubymine" | "goland"
        | "clion" | "rider") => {
            let mut args = Vec::new();
            if let Some(l) = line.filter(|l| *l > 0) {
                args.push("--line".to_owned());
                args.push(l.to_string());
            }
            args.push(file_s);
            Launch::new(jetbrains, args)
        }
        _ => return custom_command(name, &file_s, line),
    };
    Ok(launch)
}

fn custom_command(command: &str, file: &str, line: Option<u32>) -> Result<Launch, String> {
    let words = split_command_line(command)?;
    let mut words = words.into_iter();
    let program = words
        .next()
        .ok_or_else(|| "The editor command in Settings is empty.".to_owned())?;
    if program.contains("{file}") || program.contains("{line}") {
        return Err(
            "The editor command in Settings must start with the program's name, not {file}.".into(),
        );
    }
    let line_s = line.filter(|l| *l > 0).unwrap_or(1).to_string();
    let mut used_file = false;
    let mut args: Vec<String> = words
        .map(|w| {
            if w.contains("{file}") {
                used_file = true;
            }
            w.replace("{file}", file).replace("{line}", &line_s)
        })
        .collect();
    if !used_file {
        args.push(file.to_owned());
    }
    Ok(Launch::new(&program, args))
}

/// Split a command line into words: spaces separate, single or double quotes group, a
/// backslash is an ordinary character (Windows paths). Fails on an unclosed quote.
pub fn split_command_line(s: &str) -> Result<Vec<String>, String> {
    let mut words = Vec::new();
    let mut cur = String::new();
    let mut in_word = false;
    let mut quote: Option<char> = None;
    for c in s.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => cur.push(c),
            None if c == '"' || c == '\'' => {
                quote = Some(c);
                in_word = true;
            }
            None if c.is_whitespace() => {
                if in_word {
                    words.push(std::mem::take(&mut cur));
                    in_word = false;
                }
            }
            None => {
                cur.push(c);
                in_word = true;
            }
        }
    }
    if quote.is_some() {
        return Err("The editor command in Settings has a quote that is never closed.".into());
    }
    if in_word {
        words.push(cur);
    }
    Ok(words)
}

/// Show `path` in the system's file manager: a file is selected in its folder where the
/// system can do that (Windows, a Mac); a folder is opened. Elsewhere the file's folder is opened.
pub fn reveal_command(platform: Platform, path: &Path, is_dir: bool) -> Launch {
    let p = path.to_string_lossy().into_owned();
    match platform {
        Platform::Windows if is_dir => Launch::new("explorer.exe", vec![p]),
        Platform::Windows => Launch {
            program: "explorer.exe".into(),
            args: Vec::new(),
            raw_args: vec![format!("/select,\"{p}\"")],
        },
        // `-R` for a folder too: some are programs, and would be started.
        Platform::Mac => Launch::new("/usr/bin/open", vec!["-R".into(), "--".into(), p]),
        Platform::Unix => {
            let target = if is_dir {
                p
            } else {
                path.parent()
                    .map_or(p, |d| d.to_string_lossy().into_owned())
            };
            Launch::new("xdg-open", vec![target])
        }
    }
}

/// Open `path` with the system's program for it.
pub fn default_command(platform: Platform, path: &Path) -> Launch {
    let p = path.to_string_lossy().into_owned();
    match platform {
        Platform::Windows => Launch::new("explorer.exe", vec![p]),
        Platform::Mac => Launch::new("/usr/bin/open", vec!["--".into(), p]),
        Platform::Unix => Launch::new("xdg-open", vec![p]),
    }
}

/// The kinds of file "open with the system's program" may hand to the system: documents,
/// pictures, plain text and source code that no system runs when it is opened, sound and
/// video, archives. Everything else (programs, scripts, shortcuts, installers, disk images,
/// anything with no extension, and kinds not listed) could start a program, and is offered
/// "show in folder" instead.
const SAFE_TO_OPEN: &[&str] = &[
    // documents
    "pdf", "doc", "docx", "odt", "rtf", "xls", "xlsx", "ods", "csv", "tsv", "ppt", "pptx", "odp",
    "epub", // pictures
    "png", "jpg", "jpeg", "gif", "bmp", "webp", "svg", "ico", "tif", "tiff", "heic", "avif",
    // text and source code that is not run when opened
    "txt", "md", "markdown", "log", "json", "jsonc", "toml", "yaml", "yml", "xml", "ini", "cfg",
    "conf", "rs", "ts", "tsx", "jsx", "c", "h", "cpp", "hpp", "cc", "cs", "go", "java", "kt",
    "swift", "rb", "php", "css", "scss", "less", "html", "htm", "sql", "lock",
    // sound and video
    "mp3", "wav", "ogg", "flac", "m4a", "aac", "mp4", "mkv", "webm", "mov", "avi",
    // archives
    "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar",
];

/// The extension of `path` as Windows sees it: Windows drops dots and spaces at the end of a
/// name, so `tool.exe.` and `tool.exe ` are `tool.exe`. Lower case; `None` without one.
pub fn effective_extension(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_string_lossy();
    let name = name.trim_end_matches(['.', ' ']);
    let (stem, ext) = name.rsplit_once('.')?;
    if stem.is_empty() || ext.is_empty() {
        return None;
    }
    Some(ext.to_ascii_lowercase())
}

/// Whether the system may be asked to open `path` with its own program (see
/// [`SAFE_TO_OPEN`]).
pub fn is_safe_to_open(path: &Path) -> bool {
    effective_extension(path).is_some_and(|e| SAFE_TO_OPEN.contains(&e.as_str()))
}

/// Where `program` is on the PATH (with the Windows extensions tried), if anywhere.
pub fn find_on_path(program: &str) -> Option<PathBuf> {
    let direct = Path::new(program);
    if direct.components().count() > 1 {
        return direct.is_file().then(|| direct.to_path_buf());
    }
    let dirs = std::env::var_os("PATH")?;
    let exts: Vec<String> = if cfg!(windows) {
        let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
        let mut v = vec![String::new()];
        v.extend(
            pathext
                .split(';')
                .filter(|e| !e.is_empty())
                .map(str::to_owned),
        );
        v
    } else {
        vec![String::new()]
    };
    for dir in std::env::split_paths(&dirs) {
        for ext in &exts {
            let candidate = dir.join(format!("{program}{ext}"));
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    if cfg!(target_os = "macos") {
        let home = std::env::var_os("HOME").map(|h| Path::new(&h).join("Applications"));
        let inside = in_its_app(program)?;
        return [Some(PathBuf::from("/Applications")), home]
            .into_iter()
            .flatten()
            .map(|apps| apps.join(inside))
            .find(|p| is_executable_file(p));
    }
    None
}

/// Where an editor's command lies in its app on a Mac: it is on the PATH only for who asked the
/// editor to put it there.
fn in_its_app(program: &str) -> Option<&'static str> {
    Some(match program {
        "code" => "Visual Studio Code.app/Contents/Resources/app/bin/code",
        "cursor" => "Cursor.app/Contents/Resources/app/bin/cursor",
        "windsurf" => "Windsurf.app/Contents/Resources/app/bin/windsurf",
        "zed" => "Zed.app/Contents/MacOS/cli",
        "subl" => "Sublime Text.app/Contents/SharedSupport/bin/subl",
        "idea" => "IntelliJ IDEA.app/Contents/MacOS/idea",
        "webstorm" => "WebStorm.app/Contents/MacOS/webstorm",
        "pycharm" => "PyCharm.app/Contents/MacOS/pycharm",
        "phpstorm" => "PhpStorm.app/Contents/MacOS/phpstorm",
        "rubymine" => "RubyMine.app/Contents/MacOS/rubymine",
        "goland" => "GoLand.app/Contents/MacOS/goland",
        "clion" => "CLion.app/Contents/MacOS/clion",
        "rider" => "Rider.app/Contents/MacOS/rider",
        _ => return None,
    })
}

#[cfg(unix)]
fn is_executable_file(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable_file(p: &Path) -> bool {
    p.is_file()
}

/// Start `launch` detached, so it outlives this app, and do not wait for it.
fn spawn_detached(launch: &Launch, program: &Path) -> std::io::Result<()> {
    let build = |breakaway: bool| {
        let mut cmd = Command::new(program);
        cmd.args(&launch.args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            for raw in &launch.raw_args {
                cmd.raw_arg(raw);
            }
            const DETACHED_PROCESS: u32 = 0x0000_0008;
            const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
            let is_script = program
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
            let mut flags = CREATE_NEW_PROCESS_GROUP
                | if is_script {
                    CREATE_NO_WINDOW
                } else {
                    DETACHED_PROCESS
                };
            if breakaway {
                flags |= CREATE_BREAKAWAY_FROM_JOB;
            }
            cmd.creation_flags(flags);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            let _ = (breakaway, &launch.raw_args);
            cmd.process_group(0);
        }
        cmd
    };
    // A job the app runs in may forbid leaving it; then start inside it.
    let child = match build(true).spawn() {
        Ok(child) => child,
        Err(e) if cfg!(windows) && e.kind() == std::io::ErrorKind::PermissionDenied => {
            build(false).spawn()?
        }
        Err(e) => return Err(e),
    };
    reap_later(child);
    Ok(())
}

/// Collect the exit status of a quickly-finishing launcher (so it does not linger as a
/// zombie) without ever blocking: poll for a while, then let go.
fn reap_later(mut child: std::process::Child) {
    let _ = std::thread::Builder::new()
        .name("pp-files-reap".into())
        .spawn(move || {
            for _ in 0..120 {
                match child.try_wait() {
                    Ok(Some(_)) | Err(_) => return,
                    Ok(None) => std::thread::sleep(Duration::from_millis(500)),
                }
            }
        });
}

pub async fn handle(state: &State, params: FilesOpenParams) -> Result<Empty, ApiError> {
    let root = state.root(&params.workspace).await?;
    blocking(move || open(&root, &params, Platform::current())).await?;
    Ok(Empty {})
}

fn open(root: &Path, params: &FilesOpenParams, platform: Platform) -> Result<(), ApiError> {
    let path = paths::inside(root, &params.path)?;
    if !path.exists() {
        return Err(ApiError::not_found("That file or folder isn't there."));
    }
    let is_dir = path.is_dir();
    let launch = match params.with.as_str() {
        "file_manager" => reveal_command(platform, &path, is_dir),
        "default" => {
            if !is_dir && !is_safe_to_open(&path) {
                return Err(ApiError::invalid(
                    "That kind of file could start a program, so it isn't opened from here. Use Show in folder instead.",
                ));
            }
            default_command(platform, &path)
        }
        "editor" => {
            let editor = params.editor.as_deref().unwrap_or("");
            let line = if is_dir { None } else { params.line };
            editor_command(editor, &path, line).map_err(ApiError::invalid)?
        }
        other => {
            return Err(ApiError::invalid(format!(
                "\"{other}\" is not a way to open a file. Use editor, file_manager or default."
            )))
        }
    };
    let program =
        find_on_path(&launch.program).ok_or_else(|| not_found_message(params, &launch))?;
    spawn_detached(&launch, &program)
        .map_err(|e| ApiError::internal(format!("Couldn't start {}: {e}.", launch.program)))
}

fn not_found_message(params: &FilesOpenParams, launch: &Launch) -> ApiError {
    if params.with == "editor" {
        ApiError::not_found(format!(
            "The editor \"{}\" wasn't found on this computer. Install it and make sure its command (\"{}\") works in a terminal, or pick another editor in Settings.",
            params.editor.as_deref().unwrap_or("").trim(),
            launch.program
        ))
    } else {
        ApiError::not_found(format!(
            "This computer has no \"{}\" program, so the file can't be opened that way.",
            launch.program
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cmd(editor: &str, line: Option<u32>) -> Result<(String, Vec<String>), String> {
        editor_command(editor, Path::new("/w/src/a b.rs"), line).map(|l| (l.program, l.args))
    }

    fn ok(program: &str, args: &[&str]) -> Result<(String, Vec<String>), String> {
        Ok((
            program.to_owned(),
            args.iter().map(|s| (*s).to_owned()).collect(),
        ))
    }

    #[test]
    fn known_editors() {
        assert_eq!(
            cmd("vscode", Some(12)),
            ok("code", &["-g", "/w/src/a b.rs:12"])
        );
        assert_eq!(cmd("VSCode", None), ok("code", &["-g", "/w/src/a b.rs"]));
        assert_eq!(
            cmd("cursor", Some(3)),
            ok("cursor", &["-g", "/w/src/a b.rs:3"])
        );
        assert_eq!(
            cmd("windsurf", Some(3)),
            ok("windsurf", &["-g", "/w/src/a b.rs:3"])
        );
        assert_eq!(cmd("zed", Some(7)), ok("zed", &["/w/src/a b.rs:7"]));
        assert_eq!(cmd("sublime", Some(7)), ok("subl", &["/w/src/a b.rs:7"]));
        assert_eq!(
            cmd("idea", Some(9)),
            ok("idea", &["--line", "9", "/w/src/a b.rs"])
        );
        assert_eq!(cmd("webstorm", None), ok("webstorm", &["/w/src/a b.rs"]));
        // Line 0 is no line.
        assert_eq!(cmd("zed", Some(0)), ok("zed", &["/w/src/a b.rs"]));
    }

    #[test]
    fn custom_command_lines() {
        assert_eq!(cmd("nvim-qt", Some(4)), ok("nvim-qt", &["/w/src/a b.rs"]));
        assert_eq!(
            cmd("emacsclient -n +{line} {file}", Some(4)),
            ok("emacsclient", &["-n", "+4", "/w/src/a b.rs"])
        );
        // No {line}: the line is not needed; no {file}: the path is added last.
        assert_eq!(cmd("mate -w", None), ok("mate", &["-w", "/w/src/a b.rs"]));
        // {line} with no line is 1.
        assert_eq!(
            cmd("ed {file}:{line}", None),
            ok("ed", &["/w/src/a b.rs:1"])
        );
        // Quotes keep a path with spaces as one argument, with no shell involved.
        assert_eq!(
            cmd(
                r#""C:\Program Files\Ed\ed.exe" --goto "{file}:{line}""#,
                Some(2)
            ),
            ok(
                r"C:\Program Files\Ed\ed.exe",
                &["--goto", "/w/src/a b.rs:2"]
            )
        );
        // Shell syntax is not interpreted: it stays text in the arguments.
        assert_eq!(
            cmd("ed ; rm -rf / $(x) `y`", None),
            ok(
                "ed",
                &[";", "rm", "-rf", "/", "$(x)", "`y`", "/w/src/a b.rs"]
            )
        );
    }

    #[test]
    fn file_names_with_odd_characters_stay_one_argument() {
        let launch =
            editor_command("ed {file}", Path::new("/w/it's \"x\" $(y); z.rs"), Some(1)).unwrap();
        assert_eq!(launch.args, ["/w/it's \"x\" $(y); z.rs"]);
    }

    #[test]
    fn bad_editor_settings_are_sentences() {
        assert!(cmd("", None).unwrap_err().contains("No editor"));
        assert!(cmd("   ", None).is_err());
        assert!(cmd("ed \"unclosed", None).unwrap_err().contains("quote"));
        assert!(cmd("{file} x", None).is_err());
    }

    #[test]
    fn splitting_words() {
        assert_eq!(split_command_line("a  b\tc").unwrap(), ["a", "b", "c"]);
        assert_eq!(
            split_command_line("a 'b c' \"d e\"").unwrap(),
            ["a", "b c", "d e"]
        );
        assert_eq!(split_command_line("a \"\" b").unwrap(), ["a", "", "b"]);
        assert_eq!(
            split_command_line(r"C:\x\y.exe z").unwrap(),
            [r"C:\x\y.exe", "z"]
        );
        assert!(split_command_line("   ").unwrap().is_empty());
    }

    #[test]
    fn file_manager_and_default_commands() {
        let f = Path::new(r"C:\w\src\a b.rs");
        let l = reveal_command(Platform::Windows, f, false);
        assert_eq!(l.program, "explorer.exe");
        assert!(l.args.is_empty());
        assert_eq!(l.raw_args, [r#"/select,"C:\w\src\a b.rs""#]);
        let d = reveal_command(Platform::Windows, Path::new(r"C:\w\src"), true);
        assert_eq!(
            (d.program.as_str(), d.args),
            ("explorer.exe", vec![r"C:\w\src".to_owned()])
        );

        let f = Path::new("/w/src/a b.rs");
        let l = reveal_command(Platform::Unix, f, false);
        assert_eq!(
            (l.program.as_str(), l.args),
            ("xdg-open", vec!["/w/src".to_owned()])
        );
        let l = reveal_command(Platform::Unix, Path::new("/w/src"), true);
        assert_eq!(l.args, ["/w/src"]);

        let l = default_command(Platform::Unix, f);
        assert_eq!(
            (l.program.as_str(), l.args),
            ("xdg-open", vec!["/w/src/a b.rs".to_owned()])
        );
        let l = reveal_command(Platform::Mac, f, false);
        assert_eq!(
            (l.program.as_str(), l.args),
            (
                "/usr/bin/open",
                vec!["-R".to_owned(), "--".into(), "/w/src/a b.rs".into()]
            )
        );
        let l = default_command(Platform::Mac, f);
        assert_eq!(l.args, ["--", "/w/src/a b.rs"]);
        let l = default_command(Platform::Windows, Path::new(r"C:\w\a.pdf"));
        assert_eq!(
            (l.program.as_str(), l.args),
            ("explorer.exe", vec![r"C:\w\a.pdf".to_owned()])
        );
    }

    #[test]
    fn every_known_editor_is_looked_for_in_its_app_on_a_mac() {
        for editor in [
            "vscode", "cursor", "windsurf", "zed", "sublime", "idea", "webstorm", "pycharm",
            "phpstorm", "rubymine", "goland", "clion", "rider",
        ] {
            let (program, _) = cmd(editor, None).unwrap();
            assert!(in_its_app(&program).is_some(), "{editor}");
        }
        assert_eq!(in_its_app("vim"), None);
    }

    #[test]
    fn programs_are_not_started_by_default_open() {
        for bad in [
            "a.exe",
            "b.BAT",
            "c.ps1",
            "d.lnk",
            "e.sh",
            "f.desktop",
            "g.js",
            "h.msi",
            // Windows drops the dot or space at the end: these are tool.exe.
            "tool.exe.",
            "tool.exe ",
            "tool.exe. . ",
            "tool.pdf.exe",
            // Kinds that run code and that a deny-list missed.
            "a.py",
            "a.pyw",
            "a.msc",
            "a.chm",
            "a.appref-ms",
            "a.application",
            "a.settingcontent-ms",
            "a.jnlp",
            "a.iso",
            "a.vhdx",
            "a.library-ms",
            // No extension at all.
            "README",
            ".bashrc",
        ] {
            assert!(!is_safe_to_open(Path::new(bad)), "{bad}");
        }
        for fine in [
            "a.pdf",
            "b.PNG",
            "c.txt",
            "d.rs",
            "e.md",
            "notes.final.docx",
        ] {
            assert!(is_safe_to_open(Path::new(fine)), "{fine}");
        }
        assert_eq!(
            effective_extension(Path::new("tool.exe.")).as_deref(),
            Some("exe")
        );
    }

    #[test]
    fn refusals_happen_before_anything_starts() {
        use pp_protocol::WorkspaceRef;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("tool.exe"), "x").unwrap();
        let params = |path: &str, with: &str, editor: Option<&str>| FilesOpenParams {
            workspace: WorkspaceRef::Project {
                project_id: "p".into(),
            },
            path: path.into(),
            line: Some(1),
            with: with.into(),
            editor: editor.map(str::to_owned),
        };
        let run = |p: FilesOpenParams| open(dir.path(), &p, Platform::current());
        assert!(run(params("../x", "default", None)).is_err());
        assert!(run(params("/etc/passwd", "file_manager", None)).is_err());
        assert!(run(params("missing.txt", "default", None)).is_err());
        let e = run(params("tool.exe", "default", None)).unwrap_err();
        assert!(e.message.contains("program"));
        // Windows finds tool.exe under these names; elsewhere they are not there.
        for alias in ["tool.exe.", "tool.exe "] {
            let e = run(params(alias, "default", None)).unwrap_err();
            if cfg!(windows) {
                assert!(e.message.contains("program"), "{alias:?}: {}", e.message);
            }
        }
        assert!(run(params("tool.exe", "nonsense", None)).is_err());
        assert!(run(params("tool.exe", "editor", None))
            .unwrap_err()
            .message
            .contains("Settings"));
    }
}
