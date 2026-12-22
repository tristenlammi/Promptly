//! `pp-engine`: the engine with no window.
//!
//!     pp-engine [--data-dir <dir>] [--port <n>] [--token <t>] [--ui-dir <dir>] [--fake]
//!
//! Prints one line of JSON when it is ready, `{"port": 51234, "token": "..."}`, and then
//! serves until it is stopped (Ctrl+C, or its standard input closing: the shell and the
//! tests hold that pipe, so the engine never outlives whoever started it). Logs go to
//! standard error (`RUST_LOG` picks how much; `info` by default).
//!
//! The data folder defaults to the system's place for an app's data: `%LOCALAPPDATA%` on
//! Windows, `$XDG_DATA_HOME` or `~/.local/share` on Linux, `~/Library/Application Support`
//! on macOS, each with `PromptlyProjects` added.

use std::io::Write;
use std::path::PathBuf;

use pp_engine::EngineConfig;
use pp_providers::Registry;
use tokio::io::AsyncReadExt;

const USAGE: &str = "usage: pp-engine [--data-dir <dir>] [--port <n>] [--token <t>] \
                     [--ui-dir <dir>] [--fake]";

#[derive(Debug, Default, PartialEq)]
struct Args {
    data_dir: Option<PathBuf>,
    port: u16,
    token: Option<String>,
    ui_dir: Option<PathBuf>,
    fake: bool,
}

fn parse(args: impl IntoIterator<Item = String>) -> Result<Args, String> {
    let mut out = Args::default();
    let mut it = args.into_iter();
    while let Some(arg) = it.next() {
        // `--name=value` and `--name value` both.
        let (name, inline) = match arg.split_once('=') {
            Some((n, v)) if n.starts_with("--") => (n.to_owned(), Some(v.to_owned())),
            _ => (arg.clone(), None),
        };
        let mut value = |what: &str| -> Result<String, String> {
            inline
                .clone()
                .or_else(|| it.next())
                .ok_or_else(|| format!("{name} needs {what}"))
        };
        match name.as_str() {
            "--data-dir" => out.data_dir = Some(PathBuf::from(value("a folder")?)),
            "--ui-dir" => out.ui_dir = Some(PathBuf::from(value("a folder")?)),
            "--token" => out.token = Some(value("a token")?),
            "--port" => {
                let v = value("a number")?;
                out.port = v
                    .parse()
                    .map_err(|_| format!("--port needs a number from 0 to 65535, not {v:?}"))?;
            }
            "--fake" => out.fake = true,
            "-h" | "--help" => return Err(USAGE.to_owned()),
            other => return Err(format!("unknown argument {other:?}\n{USAGE}")),
        }
    }
    Ok(out)
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

/// The system's place for this app's data.
fn default_data_dir() -> anyhow::Result<PathBuf> {
    let base = if cfg!(windows) {
        env_dir("LOCALAPPDATA")
    } else if cfg!(target_os = "macos") {
        env_dir("HOME").map(|h| h.join("Library").join("Application Support"))
    } else {
        env_dir("XDG_DATA_HOME").or_else(|| env_dir("HOME").map(|h| h.join(".local").join("share")))
    };
    base.map(|b| b.join("PromptlyProjects")).ok_or_else(|| {
        anyhow::anyhow!("There is no folder for the app's data; give one with --data-dir.")
    })
}

/// Resolves when standard input closes (whoever started the engine has gone).
async fn stdin_closed() {
    let mut stdin = tokio::io::stdin();
    let mut buf = [0u8; 256];
    loop {
        match stdin.read(&mut buf).await {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
    }
}

fn main() {
    // Started by an agent as the go-between to the app's tools, not as the engine.
    if let Some(code) = pp_engine::bridge::run_if_asked() {
        std::process::exit(code);
    }
    engine_main();
}

#[tokio::main]
async fn engine_main() {
    let code = match run().await {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("pp-engine: {e}");
            1
        }
    };
    // Reading standard input holds a thread the runtime would wait for: leave at once.
    std::process::exit(code);
}

async fn run() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let args = parse(std::env::args().skip(1)).map_err(|e| anyhow::anyhow!(e))?;
    let data_dir = match args.data_dir {
        Some(d) => d,
        None => default_data_dir()?,
    };
    let data_dir = std::path::absolute(&data_dir)?;
    let running = pp_engine::start(EngineConfig {
        data_dir,
        port: args.port,
        token: args.token,
        providers: Registry::standard(args.fake),
        ui_dir: args.ui_dir,
    })
    .await?;

    let ready = serde_json::json!({ "port": running.port, "token": running.token });
    {
        let mut stdout = std::io::stdout().lock();
        writeln!(stdout, "{ready}")?;
        stdout.flush()?;
    }

    tokio::select! {
        _ = tokio::signal::ctrl_c() => tracing::info!("stopping: Ctrl+C"),
        _ = stdin_closed() => tracing::info!("stopping: standard input closed"),
    }
    running.stop().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Result<Args, String> {
        parse(list.iter().map(|s| s.to_string()))
    }

    #[test]
    fn parses() {
        assert_eq!(args(&[]).unwrap(), Args::default());
        let a = args(&[
            "--data-dir",
            "/d",
            "--port=4000",
            "--token",
            "t",
            "--ui-dir",
            "/u",
            "--fake",
        ])
        .unwrap();
        assert_eq!(
            a,
            Args {
                data_dir: Some(PathBuf::from("/d")),
                port: 4000,
                token: Some("t".into()),
                ui_dir: Some(PathBuf::from("/u")),
                fake: true,
            }
        );
        assert!(args(&["--port", "x"]).is_err());
        assert!(args(&["--port"]).is_err());
        assert!(args(&["--what"]).is_err());
    }

    #[test]
    fn has_a_default_data_dir() {
        // Every system the tests run on has one of the variables.
        let d = default_data_dir().unwrap();
        assert!(d.ends_with("PromptlyProjects"));
    }
}
