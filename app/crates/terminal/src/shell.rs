//! Which shell a terminal starts.

#[cfg(not(target_os = "macos"))]
use std::path::Path;
use std::path::PathBuf;

pub(crate) struct Shell {
    pub program: PathBuf,
    pub args: Vec<String>,
    /// What the terminal is called when nobody names it: the shell's own name.
    pub name: String,
}

#[cfg(windows)]
fn find_on_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
}

fn shell(program: PathBuf, args: &[&str]) -> Shell {
    let name = program
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "shell".into());
    Shell {
        program,
        args: args.iter().map(|a| (*a).to_owned()).collect(),
        name,
    }
}

/// PowerShell 7, else Windows PowerShell, else `cmd.exe`.
#[cfg(windows)]
pub(crate) fn pick() -> Shell {
    if let Some(p) = find_on_path("pwsh.exe") {
        return shell(p, &["-NoLogo"]);
    }
    if let Some(p) = find_on_path("powershell.exe") {
        return shell(p, &["-NoLogo"]);
    }
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let legacy = Path::new(&root).join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    if legacy.is_file() {
        return shell(legacy, &["-NoLogo"]);
    }
    let cmd = std::env::var_os("COMSPEC")
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .unwrap_or_else(|| PathBuf::from("cmd.exe"));
    shell(cmd, &[])
}

/// `$SHELL`, else `/bin/bash` (a Mac: `/bin/zsh`), else `/bin/sh`. On a Mac a terminal's shell
/// is a login shell, and people's files count on it.
#[cfg(unix)]
pub(crate) fn pick() -> Shell {
    let args: &[&str] = if cfg!(target_os = "macos") {
        &["-l"]
    } else {
        &[]
    };
    if let Some(s) = std::env::var_os("SHELL").map(PathBuf::from) {
        if !s.as_os_str().is_empty() && s.is_file() {
            return shell(s, args);
        }
    }
    #[cfg(target_os = "macos")]
    return shell(PathBuf::from("/bin/zsh"), args);
    #[cfg(not(target_os = "macos"))]
    fallback()
}

#[cfg(all(unix, not(target_os = "macos")))]
fn fallback() -> Shell {
    let bash = Path::new("/bin/bash");
    if bash.is_file() {
        return shell(bash.to_path_buf(), &[]);
    }
    shell(PathBuf::from("/bin/sh"), &[])
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_shell_is_found() {
        let s = super::pick();
        assert!(!s.name.is_empty());
    }
}
