//! Looking for a program along `PATH`.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// Where `name` would be started from if it were typed in a terminal, or `None`.
///
/// On Windows `PATHEXT` is honoured, limited to what can be started as a program (`.exe`,
/// `.com`, `.cmd`, `.bat`); with no `PATHEXT` set, `.exe`, `.cmd` and `.bat` are tried. On
/// Unix the file must be a regular file with an executable bit. A `name` that already holds a
/// path separator is checked as it stands and `PATH` is not searched.
pub fn find_program(name: &str) -> Option<PathBuf> {
    find_program_in(name, std::env::var_os("PATH").as_deref())
}

/// [`find_program`] with an explicit `PATH`, for tests and for callers that build their own.
pub fn find_program_in(name: &str, path_var: Option<&OsStr>) -> Option<PathBuf> {
    if name.is_empty() {
        return None;
    }
    let exts = extensions();
    if name.contains('/') || name.contains(std::path::MAIN_SEPARATOR) {
        return candidates(Path::new(name), &exts)
            .into_iter()
            .find(|c| is_runnable(c));
    }
    let path_var = path_var?;
    for dir in std::env::split_paths(path_var) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let base = dir.join(name);
        if let Some(found) = candidates(&base, &exts)
            .into_iter()
            .find(|c| is_runnable(c))
        {
            return Some(found);
        }
    }
    None
}

#[cfg(windows)]
fn extensions() -> Vec<OsString> {
    const RUNNABLE: [&str; 4] = [".exe", ".com", ".cmd", ".bat"];
    let mut out: Vec<OsString> = Vec::new();
    if let Some(pathext) = std::env::var_os("PATHEXT") {
        for ext in pathext.to_string_lossy().split(';') {
            let lower = ext.trim().to_ascii_lowercase();
            if RUNNABLE.contains(&lower.as_str()) && !out.iter().any(|e| e == lower.as_str()) {
                out.push(OsString::from(lower));
            }
        }
    }
    if out.is_empty() {
        out = [".exe", ".cmd", ".bat"]
            .into_iter()
            .map(OsString::from)
            .collect();
    }
    out
}

#[cfg(not(windows))]
fn extensions() -> Vec<OsString> {
    Vec::new()
}

/// The files to try for one base path: as typed (if it already ends in a runnable extension
/// on Windows, or always on Unix), then with each extension added.
#[cfg(windows)]
fn candidates(base: &Path, exts: &[OsString]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let has_ext = base
        .extension()
        .map(|e| {
            let dotted = format!(".{}", e.to_string_lossy().to_ascii_lowercase());
            exts.iter().any(|x| x.to_string_lossy() == dotted)
        })
        .unwrap_or(false);
    if has_ext {
        out.push(base.to_path_buf());
    }
    for ext in exts {
        let mut s: OsString = base.as_os_str().to_owned();
        s.push(ext);
        out.push(PathBuf::from(s));
    }
    out
}

#[cfg(not(windows))]
fn candidates(base: &Path, _exts: &[OsString]) -> Vec<PathBuf> {
    vec![base.to_path_buf()]
}

#[cfg(windows)]
fn is_runnable(path: &Path) -> bool {
    path.is_file()
}

#[cfg(unix)]
fn is_runnable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_program(dir: &Path, file: &str) -> PathBuf {
        let p = dir.join(file);
        std::fs::write(&p, "echo hi\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        p
    }

    fn path_of(dirs: &[&Path]) -> OsString {
        std::env::join_paths(dirs).unwrap()
    }

    #[test]
    fn finds_a_program_in_the_first_directory_that_has_it() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let file = if cfg!(windows) { "tool.cmd" } else { "tool" };
        let first = make_program(a.path(), file);
        make_program(b.path(), file);
        let found = find_program_in("tool", Some(&path_of(&[a.path(), b.path()]))).unwrap();
        assert_eq!(found, first);
    }

    #[test]
    fn returns_none_when_nothing_matches() {
        let a = tempfile::tempdir().unwrap();
        assert!(find_program_in("nothing-here", Some(&path_of(&[a.path()]))).is_none());
        assert!(find_program_in("nothing-here", None).is_none());
        assert!(find_program_in("", Some(&path_of(&[a.path()]))).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_file_without_the_executable_bit_is_not_a_program() {
        let a = tempfile::tempdir().unwrap();
        std::fs::write(a.path().join("plain"), "x").unwrap();
        assert!(find_program_in("plain", Some(&path_of(&[a.path()]))).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn windows_finds_exe_cmd_and_bat() {
        let a = tempfile::tempdir().unwrap();
        for ext in ["exe", "cmd", "bat"] {
            let name = format!("prog-{ext}");
            let file = format!("{name}.{ext}");
            let made = make_program(a.path(), &file);
            let found = find_program_in(&name, Some(&path_of(&[a.path()])));
            assert_eq!(found, Some(made), "extension {ext}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_accepts_a_name_that_already_has_its_extension() {
        let a = tempfile::tempdir().unwrap();
        let made = make_program(a.path(), "shim.cmd");
        assert_eq!(
            find_program_in("shim.cmd", Some(&path_of(&[a.path()]))),
            Some(made)
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_ignores_files_that_are_not_programs() {
        let a = tempfile::tempdir().unwrap();
        make_program(a.path(), "notes.txt");
        assert!(find_program_in("notes", Some(&path_of(&[a.path()]))).is_none());
        assert!(find_program_in("notes.txt", Some(&path_of(&[a.path()]))).is_none());
    }

    #[test]
    fn a_name_with_a_directory_is_taken_as_it_stands() {
        let a = tempfile::tempdir().unwrap();
        let file = if cfg!(windows) {
            "direct.cmd"
        } else {
            "direct"
        };
        let made = make_program(a.path(), file);
        let typed = a.path().join(if cfg!(windows) { "direct" } else { file });
        let found = find_program_in(typed.to_str().unwrap(), None);
        assert_eq!(found, Some(made));
    }
}
