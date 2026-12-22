//! What is running: programs started under this app that are listening on a port of this
//! computer (a dev server an agent started, the app being built).
//!
//! A program counts as started under this app when the engine is among its ancestors, or,
//! for one whose starter has since ended (so its line of ancestors is broken), when the way
//! it was started names a project's folder or one of the app's copies of a project. The
//! engine's own ports are left out. Only what this list names can be stopped through here.

use std::collections::HashMap;
use std::time::Duration;

use pp_protocol::api::running::RunningServer;
#[cfg(windows)]
use serde_json::Value;

use crate::core::Engine;
use crate::util::clip;

const LIMIT: Duration = Duration::from_secs(12);

/// One listening program, before it is known whose it is.
struct Listener {
    pid: u32,
    port: u16,
    name: String,
    command: String,
    /// The engine is among its ancestors.
    ours: bool,
}

#[cfg(windows)]
async fn listeners() -> Vec<Listener> {
    // One look at every process and every listening port, as JSON.
    let me = std::process::id();
    let script = format!(
        "$ErrorActionPreference='SilentlyContinue';$me={me};\
         $by=@{{}};Get-CimInstance Win32_Process|ForEach-Object{{$by[[int]$_.ProcessId]=$_}};\
         function Mine($id){{$n=0;while($id -and $n -lt 60){{if($id -eq $me){{return $true}};$p=$by[[int]$id];if(-not $p){{return $false}};$id=[int]$p.ParentProcessId;$n++}};return $false}};\
         $out=@();Get-NetTCPConnection -State Listen|ForEach-Object{{$id=[int]$_.OwningProcess;$p=$by[$id];if($p -and $id -ne $me){{$out+=[pscustomobject]@{{pid=$id;port=[int]$_.LocalPort;name=[string]$p.Name;command=[string]$p.CommandLine;ours=(Mine $id)}}}}}};\
         ConvertTo-Json -Compress -InputObject @($out)"
    );
    let mut cmd = tokio::process::Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
    pp_proc::prepare(&mut cmd);
    let limits = pp_proc::Limits {
        time: LIMIT,
        stdout: 2_000_000,
        stderr: 10_000,
    };
    let Ok(out) = pp_proc::run(cmd, None, limits).await else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(text.trim()) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|e| {
            Some(Listener {
                pid: e.get("pid")?.as_u64()? as u32,
                port: u16::try_from(e.get("port")?.as_u64()?).ok()?,
                name: e
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                command: e
                    .get("command")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                ours: e.get("ours").and_then(Value::as_bool).unwrap_or(false),
            })
        })
        .collect()
}

#[cfg(not(windows))]
async fn listeners() -> Vec<Listener> {
    let me = std::process::id();
    let mut cmd = tokio::process::Command::new("ss");
    cmd.args(["-ltnpH"]);
    pp_proc::prepare(&mut cmd);
    let limits = pp_proc::Limits {
        time: LIMIT,
        stdout: 2_000_000,
        stderr: 10_000,
    };
    let Ok(out) = pp_proc::run(cmd, None, limits).await else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let parent = |pid: u32| -> Option<u32> {
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        // "pid (name) state ppid ...": the name may hold spaces and brackets.
        stat.rsplit_once(") ")?.1.split(' ').nth(1)?.parse().ok()
    };
    let mut found = Vec::new();
    for line in text.lines() {
        // "LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=123,fd=22))"
        let Some(port) = line
            .split_whitespace()
            .nth(3)
            .and_then(|a| a.rsplit_once(':'))
            .and_then(|(_, p)| p.parse::<u16>().ok())
        else {
            continue;
        };
        let Some(pid) = line
            .split("pid=")
            .nth(1)
            .and_then(|r| r.split(|c: char| !c.is_ascii_digit()).next())
            .and_then(|p| p.parse::<u32>().ok())
        else {
            continue;
        };
        if pid == me {
            continue;
        }
        let mut ours = false;
        let (mut at, mut steps) = (pid, 0);
        while let Some(up) = parent(at) {
            if up == me {
                ours = true;
                break;
            }
            if up <= 1 || steps > 60 {
                break;
            }
            at = up;
            steps += 1;
        }
        let command = std::fs::read(format!("/proc/{pid}/cmdline"))
            .map(|b| {
                String::from_utf8_lossy(&b)
                    .replace('\0', " ")
                    .trim()
                    .to_owned()
            })
            .unwrap_or_default();
        // Where it works says whose it is as well as how it was started does.
        let cwd = std::fs::read_link(format!("/proc/{pid}/cwd"))
            .map(|p| p.display().to_string())
            .unwrap_or_default();
        let name = std::fs::read_to_string(format!("/proc/{pid}/comm"))
            .map(|s| s.trim().to_owned())
            .unwrap_or_default();
        found.push(Listener {
            pid,
            port,
            name,
            command: format!("{command} [in {cwd}]"),
            ours,
        });
    }
    found
}

/// A path as it may be written in a command line, for comparing.
fn plain(path: &str) -> String {
    path.replace('\\', "/").to_lowercase()
}

/// The servers started under this app that are listening now, lowest port first.
pub async fn list(engine: &Engine) -> Vec<RunningServer> {
    let projects = engine.store.projects().await.unwrap_or_default();
    let copies = plain(&engine.data_dir.join("worktrees").display().to_string());
    // The folders that mark a program as a project's: its own, and the app's copies of it.
    let marks: Vec<(String, String)> = projects
        .iter()
        .flat_map(|p| {
            [
                (plain(&p.path), p.id.clone()),
                (format!("{copies}/{}", p.id.to_lowercase()), p.id.clone()),
            ]
        })
        .collect();
    let mut by_port: HashMap<(u32, u16), RunningServer> = HashMap::new();
    for l in listeners().await {
        let command = plain(&l.command);
        let project_id = marks
            .iter()
            .filter(|(mark, _)| !mark.is_empty() && command.contains(mark.as_str()))
            // The longest folder that fits is the one it is in.
            .max_by_key(|(mark, _)| mark.len())
            .map(|(_, id)| id.clone());
        if !l.ours && project_id.is_none() {
            continue;
        }
        by_port
            .entry((l.pid, l.port))
            .or_insert_with(|| RunningServer {
                pid: l.pid,
                port: l.port,
                url: format!("http://localhost:{}", l.port),
                name: l.name.trim_end_matches(".exe").to_owned(),
                command: clip(&l.command, 300),
                project_id,
            });
    }
    let mut servers: Vec<RunningServer> = by_port.into_values().collect();
    servers.extend(engine.runs.files());
    servers.sort_by_key(|s| (s.port, s.pid));
    servers
}

/// Stop one of the listed servers and whatever it started. Err is in words for the person.
pub async fn stop(engine: &Engine, pid: u32, port: Option<u16>) -> Result<(), String> {
    if pid == 0 {
        // A folder's files, served by the engine itself.
        return match port {
            Some(port) if engine.runs.stop_files(port) => Ok(()),
            _ => Err("That is not running any more.".into()),
        };
    }
    if !list(engine).await.iter().any(|s| s.pid == pid) {
        return Err("That program is not one this app started, or it has ended already.".into());
    }
    let mut cmd = if cfg!(windows) {
        let mut c = tokio::process::Command::new("taskkill");
        c.args(["/PID", &pid.to_string(), "/T", "/F"]);
        c
    } else {
        let mut c = tokio::process::Command::new("kill");
        c.arg(pid.to_string());
        c
    };
    pp_proc::prepare(&mut cmd);
    let limits = pp_proc::Limits {
        time: LIMIT,
        stdout: 10_000,
        stderr: 10_000,
    };
    match pp_proc::run(cmd, None, limits).await {
        Ok(out) if out.status.success() => Ok(()),
        Ok(out) => Err(format!(
            "It could not be stopped: {}",
            clip(&String::from_utf8_lossy(&out.stderr), 200)
        )),
        Err(_) => Err("It could not be stopped.".into()),
    }
}
