//! What kind of app a project is and how it is started, read from its files.
//!
//! It fills in the setup the person is shown when a project is added, and is what an agent
//! is told to begin with when a project has no start command yet. It only reads, never
//! runs anything, and says nothing where the files do not say it plainly: a wrong command
//! costs more than none, since the orchestrator can work one out and try it.

use std::path::{Path, PathBuf};

use pp_protocol::api::projects::AppKind;

/// The most of a source file that is read for its options.
const MOST: u64 = 256 * 1024;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Guess {
    pub kind: Option<AppKind>,
    pub run: Option<String>,
}

impl Guess {
    fn of(kind: AppKind, run: Option<String>) -> Self {
        Self {
            kind: Some(kind),
            run,
        }
    }
}

struct Folder<'a>(&'a Path);

impl Folder<'_> {
    fn has(&self, name: &str) -> bool {
        self.0.join(name).exists()
    }

    fn text(&self, name: &str) -> Option<String> {
        let path = self.0.join(name);
        let meta = std::fs::metadata(&path).ok()?;
        if !meta.is_file() || meta.len() > MOST {
            return None;
        }
        std::fs::read_to_string(path).ok()
    }

    /// The names in a folder of it, in order.
    fn names(&self, dir: &str) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(self.0.join(dir))
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn ending(&self, end: &str) -> Option<String> {
        self.names("").into_iter().find(|n| n.ends_with(end))
    }
}

/// Read what a project's files say. Quick: a handful of files at its top.
pub async fn guess(folder: &Path) -> Guess {
    let folder: PathBuf = folder.to_owned();
    tokio::task::spawn_blocking(move || read(&folder))
        .await
        .unwrap_or_default()
}

fn read(path: &Path) -> Guess {
    let f = Folder(path);
    // An engine's own project file says more than any language's.
    if f.has("project.godot") {
        return Guess::of(AppKind::Game, Some("godot --path .".into()));
    }
    if f.has("ProjectSettings/ProjectVersion.txt") || f.ending(".uproject").is_some() {
        return Guess::of(AppKind::Game, None);
    }
    [package, flutter, python, go, rust, dotnet, php, ruby, phone]
        .iter()
        .find_map(|look| look(&f))
        .unwrap_or_else(|| {
            if f.has("index.html") {
                // Its files are served as they are: no command is needed.
                Guess::of(AppKind::Web, None)
            } else {
                Guess::default()
            }
        })
}

/// `package.json`.
fn package(f: &Folder) -> Option<Guess> {
    let package: serde_json::Value = serde_json::from_str(&f.text("package.json")?).ok()?;
    let uses = |name: &str| {
        ["dependencies", "devDependencies"]
            .iter()
            .any(|part| package[part].get(name).is_some())
    };
    let (with, dashes) = if f.has("pnpm-lock.yaml") {
        ("pnpm", "")
    } else if f.has("yarn.lock") {
        ("yarn", "")
    } else if f.has("bun.lock") || f.has("bun.lockb") {
        ("bun", "")
    } else {
        ("npm", "-- ")
    };
    let script = |name: &str| {
        package["scripts"][name]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    let start = ["dev", "start"]
        .into_iter()
        .find_map(|name| Some((name, script(name)?)));
    let run = |name: &str| format!("{with} run {name}");
    let says = |word: &str| start.is_some_and(|(_, s)| s.contains(word));
    if f.has("src-tauri") || uses("@tauri-apps/cli") || says("tauri") {
        return Some(Guess::of(
            AppKind::Desktop,
            script("tauri").map(|_| format!("{} dev", run("tauri"))),
        ));
    }
    if uses("electron") || says("electron") {
        return Some(Guess::of(AppKind::Desktop, start.map(|(n, _)| run(n))));
    }
    if uses("expo") || says("expo") {
        return Some(Guess::of(
            AppKind::Phone,
            uses("react-native-web").then(|| "npx expo start --web --port {port}".into()),
        ));
    }
    if uses("react-native") {
        return Some(Guess::of(AppKind::Phone, None));
    }
    if let Some((name, line)) = start {
        // The port is in the PORT variable; these read it only from their options.
        let own_option = line
            .split_whitespace()
            .next()
            .is_some_and(|w| ["vite", "astro", "ng"].contains(&w));
        let port = if own_option {
            format!(" {dashes}--port {{port}}")
        } else {
            String::new()
        };
        return Some(Guess::of(AppKind::Web, Some(run(name) + &port)));
    }
    if package.get("bin").is_some() {
        return Some(Guess::of(AppKind::Cli, None));
    }
    // Tools for the pages of something else (a site in another language) say nothing of it.
    (package.get("main").is_some() || package.get("exports").is_some())
        .then(|| Guess::of(AppKind::Library, None))
        .filter(|_| {
            ![
                "go.mod",
                "Cargo.toml",
                "manage.py",
                "pyproject.toml",
                "composer.json",
                "Gemfile",
            ]
            .iter()
            .any(|n| f.has(n))
        })
}

fn flutter(f: &Folder) -> Option<Guess> {
    let text = f.text("pubspec.yaml")?;
    text.contains("flutter:").then(|| {
        Guess::of(
            AppKind::Phone,
            f.has("web")
                .then(|| "flutter run -d web-server --web-port {port}".into()),
        )
    })
}

fn python(f: &Folder) -> Option<Guess> {
    let needs = ["requirements.txt", "pyproject.toml", "Pipfile"]
        .iter()
        .filter_map(|n| f.text(n))
        .collect::<String>()
        .to_lowercase();
    // A tool that keeps the project's own Python runs its programs too.
    let py = if f.has("uv.lock") {
        "uv run python"
    } else if f.has("poetry.lock") {
        "poetry run python"
    } else {
        "python"
    };
    if f.has("manage.py") {
        return Some(Guess::of(
            AppKind::Web,
            Some(format!("{py} manage.py runserver 127.0.0.1:{{port}}")),
        ));
    }
    let main = ["main.py", "app.py", "server.py"]
        .into_iter()
        .find_map(|n| Some((n, f.text(n)?)));
    if needs.is_empty() && main.is_none() {
        return None;
    }
    let from = |word: &str| {
        needs.contains(word)
            || main.as_ref().is_some_and(|(_, t)| {
                t.contains(&format!("import {word}")) || t.contains(&format!("from {word}"))
            })
    };
    let named = |made: &str| {
        // `app = FastAPI(...)`: the name the server is told to look for.
        let (file, text) = main.as_ref()?;
        let name = text.lines().find_map(|l| {
            let (name, value) = l.split_once('=')?;
            let name = name.split(':').next()?.trim();
            (value.trim_start().starts_with(made)
                && !name.is_empty()
                && name.chars().all(|c| c.is_alphanumeric() || c == '_'))
            .then(|| name.to_owned())
        })?;
        Some((file.trim_end_matches(".py").to_owned(), name))
    };
    if from("fastapi") {
        let run = named("FastAPI(").map(|(file, app)| {
            format!("{py} -m uvicorn {file}:{app} --host 127.0.0.1 --port {{port}}")
        });
        return Some(Guess::of(AppKind::Web, run));
    }
    if from("flask") {
        let run = named("Flask(")
            .map(|(file, app)| format!("{py} -m flask --app {file}:{app} run --port {{port}}"));
        return Some(Guess::of(AppKind::Web, run));
    }
    if from("streamlit") {
        let run = main.as_ref().map(|(file, _)| {
            format!("{py} -m streamlit run {file} --server.port {{port}} --server.headless true")
        });
        return Some(Guess::of(AppKind::Web, run));
    }
    let start = main.as_ref().map(|(file, _)| format!("{py} {file}"));
    if from("pygame") || from("arcade") {
        return Some(Guess::of(AppKind::Game, start));
    }
    if [
        "PyQt5",
        "PyQt6",
        "PySide6",
        "tkinter",
        "customtkinter",
        "kivy",
    ]
    .iter()
    .any(|w| from(w) || needs.contains(&w.to_lowercase()))
    {
        return Some(Guess::of(AppKind::Desktop, start));
    }
    needs
        .contains("[project.scripts]")
        .then(|| Guess::of(AppKind::Cli, None))
}

fn go(f: &Folder) -> Option<Guess> {
    let module = f.text("go.mod")?;
    let main = if f.has("main.go") {
        Some((".".to_owned(), "main.go".to_owned()))
    } else {
        // One program under cmd, or the one named as the module is: tools stand beside it.
        // Otherwise only the project can say which.
        let all: Vec<String> = f
            .names("cmd")
            .into_iter()
            .filter(|n| f.has(&format!("cmd/{n}/main.go")))
            .collect();
        let named = module
            .lines()
            .find_map(|l| l.trim().strip_prefix("module "))
            .and_then(|path| {
                // "/v2" at the end is a version, not a name.
                path.trim().rsplit('/').find(|part| {
                    let digits = part.strip_prefix('v').unwrap_or("");
                    digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit())
                })
            });
        match all.as_slice() {
            [one] => Some(one),
            _ => all.iter().find(|n| Some(n.as_str()) == named),
        }
        .map(|n| (format!("./cmd/{n}"), format!("cmd/{n}/main.go")))
    };
    let Some((what, file)) = main else {
        return Some(if f.has("cmd") {
            Guess::default()
        } else {
            Guess::of(AppKind::Library, None)
        });
    };
    if module.contains("ebiten") || module.contains("raylib") {
        return Some(Guess::of(AppKind::Game, Some(format!("go run {what}"))));
    }
    if module.contains("fyne.io") || module.contains("wailsapp") {
        return Some(Guess::of(AppKind::Desktop, None));
    }
    // The options the program itself declares.
    let dir = file.rsplit_once('/').map_or("", |(d, _)| d);
    let code: String = f
        .names(dir)
        .iter()
        .filter(|n| n.ends_with(".go") && !n.ends_with("_test.go"))
        .filter_map(|n| {
            f.text(&if dir.is_empty() {
                n.clone()
            } else {
                format!("{dir}/{n}")
            })
        })
        .collect();
    let option = |names: &[&str]| -> Option<String> {
        names
            .iter()
            .find(|n| {
                code.contains("flag.")
                    && (code.contains(&format!("(\"{n}\"")) || code.contains(&format!(", \"{n}\"")))
            })
            .map(|n| (*n).to_owned())
    };
    let address = option(&["addr", "listen", "http", "bind"]);
    let port = option(&["port", "p"]);
    let serves = code.contains("net/http")
        || code.contains("ListenAndServe")
        || address.is_some()
        || ["gin-gonic", "labstack/echo", "gofiber", "go-chi"]
            .iter()
            .any(|w| module.contains(w));
    if !serves {
        return Some(Guess::of(AppKind::Cli, Some(format!("go run {what}"))));
    }
    let run = match (address, port) {
        (Some(a), _) => Some(format!("go run {what} -{a} 127.0.0.1:{{port}}")),
        (None, Some(p)) => Some(format!("go run {what} -{p} {{port}}")),
        (None, None) => code
            .contains("Getenv(\"PORT\")")
            .then(|| format!("go run {what}")),
    }
    .map(|run| match option(&["data", "data-dir", "datadir"]) {
        Some(d) => format!("{run} -{d} {{data}}"),
        None => run,
    });
    Some(Guess::of(AppKind::Web, run))
}

fn rust(f: &Folder) -> Option<Guess> {
    let cargo = f.text("Cargo.toml")?;
    let uses = |names: &[&str]| {
        cargo.lines().any(|l| {
            let name = l
                .split(['=', '.', ' '])
                .next()
                .unwrap_or("")
                .trim_matches('"');
            names.contains(&name)
        })
    };
    let main = f.text("src/main.rs");
    let run = main.is_some().then(|| "cargo run".to_owned());
    if uses(&["bevy", "ggez", "macroquad", "raylib", "fyrox"]) {
        return Some(Guess::of(AppKind::Game, run));
    }
    if uses(&[
        "eframe", "iced", "slint", "gtk4", "gtk", "tauri", "dioxus", "floem", "gpui",
    ]) {
        return Some(Guess::of(AppKind::Desktop, run));
    }
    if uses(&["axum", "actix-web", "rocket", "warp", "tide", "poem"]) {
        let takes_port = main.as_ref().is_some_and(|m| m.contains("\"PORT\""));
        return Some(Guess::of(AppKind::Web, run.filter(|_| takes_port)));
    }
    match (main, cargo.contains("[workspace]")) {
        (Some(_), _) => Some(Guess::of(AppKind::Cli, Some("cargo run --".into()))),
        // Several packages: only the project can say which of them is the app.
        (None, true) => Some(Guess::default()),
        (None, false) => f
            .has("src/lib.rs")
            .then(|| Guess::of(AppKind::Library, None)),
    }
}

fn dotnet(f: &Folder) -> Option<Guess> {
    let text = f.text(&f.ending(".csproj")?)?;
    Some(if text.contains("Microsoft.NET.Sdk.Web") {
        Guess::of(
            AppKind::Web,
            Some("dotnet run --urls http://127.0.0.1:{port}".into()),
        )
    } else if text.contains("UseWPF")
        || text.contains("UseWindowsForms")
        || text.contains("Avalonia")
    {
        Guess::of(AppKind::Desktop, Some("dotnet run".into()))
    } else if text.contains("<OutputType>Exe") {
        Guess::of(AppKind::Cli, Some("dotnet run".into()))
    } else {
        Guess::of(AppKind::Library, None)
    })
}

fn php(f: &Folder) -> Option<Guess> {
    let run = if f.has("artisan") {
        "php artisan serve --port={port}"
    } else if f.has("public/index.php") {
        "php -S 127.0.0.1:{port} -t public"
    } else if f.has("index.php") {
        "php -S 127.0.0.1:{port}"
    } else {
        return None;
    };
    Some(Guess::of(AppKind::Web, Some(run.into())))
}

fn ruby(f: &Folder) -> Option<Guess> {
    if f.has("bin/rails") {
        let run = "ruby bin/rails server -b 127.0.0.1 -p {port}";
        return Some(Guess::of(AppKind::Web, Some(run.into())));
    }
    f.has("config.ru")
        .then(|| Guess::of(AppKind::Web, Some("rackup -o 127.0.0.1 -p {port}".into())))
}

/// Android's and Apple's own projects: what they start on, only the computer can say.
fn phone(f: &Folder) -> Option<Guess> {
    (f.has("app/src/main/AndroidManifest.xml") || f.ending(".xcodeproj").is_some())
        .then(|| Guess::of(AppKind::Phone, None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use AppKind::*;

    fn of(files: &[(&str, &str)]) -> (Option<AppKind>, Option<String>) {
        let tmp = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let path = tmp.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let g = read(tmp.path());
        (g.kind, g.run)
    }

    fn is(files: &[(&str, &str)], kind: AppKind, run: Option<&str>) {
        assert_eq!(of(files), (Some(kind), run.map(str::to_owned)), "{files:?}");
    }

    #[test]
    fn javascript() {
        let vite = r#"{"scripts":{"dev":"vite --open"}}"#;
        is(
            &[("package.json", vite)],
            Web,
            Some("npm run dev -- --port {port}"),
        );
        is(
            &[("package.json", vite), ("pnpm-lock.yaml", "")],
            Web,
            Some("pnpm run dev --port {port}"),
        );
        is(
            &[("package.json", r#"{"scripts":{"start":"node server.js"}}"#)],
            Web,
            Some("npm run start"),
        );
        is(
            &[(
                "package.json",
                r#"{"scripts":{"dev":"electron ."},"devDependencies":{"electron":"1"}}"#,
            )],
            Desktop,
            Some("npm run dev"),
        );
        is(
            &[
                (
                    "package.json",
                    r#"{"scripts":{"dev":"vite","tauri":"tauri"}}"#,
                ),
                ("src-tauri/Cargo.toml", ""),
            ],
            Desktop,
            Some("npm run tauri dev"),
        );
        is(
            &[(
                "package.json",
                r#"{"scripts":{"start":"expo start"},"dependencies":{"expo":"1"}}"#,
            )],
            Phone,
            None,
        );
        is(&[("package.json", r#"{"bin":"x.js"}"#)], Cli, None);
        is(&[("package.json", r#"{"main":"x.js"}"#)], Library, None);
    }

    #[test]
    fn a_go_server_is_started_with_the_options_it_declares() {
        let main = r#"package main
import ("flag"; "net/http")
var addr = flag.String("addr", "127.0.0.1:8443", "where")
var data = flag.String("data", "data", "folder")"#;
        is(
            &[("go.mod", "module cotta"), ("cmd/cotta/main.go", main)],
            Web,
            Some("go run ./cmd/cotta -addr 127.0.0.1:{port} -data {data}"),
        );
        // A tool stands beside it: the program is the one named as the module.
        is(
            &[
                ("go.mod", "module example.com/me/cotta/v2\n\ngo 1.26"),
                ("cmd/cotta/main.go", main),
                ("cmd/devtool/main.go", "package main"),
            ],
            Web,
            Some("go run ./cmd/cotta -addr 127.0.0.1:{port} -data {data}"),
        );
        // The pages' own tools beside it say nothing of how it is started.
        is(
            &[
                ("go.mod", "module x"),
                (
                    "package.json",
                    r#"{"main":"x.js","devDependencies":{"tailwindcss":"4"}}"#,
                ),
                ("main.go", "import \"net/http\"\nos.Getenv(\"PORT\")"),
            ],
            Web,
            Some("go run ."),
        );
        // It serves, but nothing says on what port.
        is(
            &[
                ("go.mod", ""),
                ("main.go", "http.ListenAndServe(\":80\", nil)"),
            ],
            Web,
            None,
        );
        is(
            &[("go.mod", ""), ("main.go", "fmt.Println()")],
            Cli,
            Some("go run ."),
        );
        // Two programs: only the project can say which.
        assert_eq!(
            of(&[("go.mod", ""), ("cmd/a/main.go", ""), ("cmd/b/main.go", "")]),
            (None, None)
        );
    }

    #[test]
    fn python_rust_and_the_rest() {
        is(
            &[("manage.py", "")],
            Web,
            Some("python manage.py runserver 127.0.0.1:{port}"),
        );
        is(
            &[
                ("requirements.txt", "FastAPI==1\n"),
                (
                    "main.py",
                    "from fastapi import FastAPI\napi: FastAPI = FastAPI()\n",
                ),
                ("uv.lock", ""),
            ],
            Web,
            Some("uv run python -m uvicorn main:api --host 127.0.0.1 --port {port}"),
        );
        is(
            &[("app.py", "from flask import Flask\napp = Flask(__name__)")],
            Web,
            Some("python -m flask --app app:app run --port {port}"),
        );
        is(
            &[("main.py", "import pygame")],
            Game,
            Some("python main.py"),
        );
        is(
            &[
                ("Cargo.toml", "[dependencies]\nbevy = \"1\""),
                ("src/main.rs", ""),
            ],
            Game,
            Some("cargo run"),
        );
        is(
            &[
                ("Cargo.toml", "[dependencies]\naxum = \"1\""),
                ("src/main.rs", ""),
            ],
            Web,
            None,
        );
        is(
            &[("Cargo.toml", "[package]"), ("src/lib.rs", "")],
            Library,
            None,
        );
        is(
            &[("X.csproj", "<Project Sdk=\"Microsoft.NET.Sdk.Web\">")],
            Web,
            Some("dotnet run --urls http://127.0.0.1:{port}"),
        );
        is(
            &[("artisan", "")],
            Web,
            Some("php artisan serve --port={port}"),
        );
        is(&[("project.godot", "")], Game, Some("godot --path ."));
        is(&[("index.html", "")], Web, None);
        assert_eq!(of(&[("notes.txt", "")]), (None, None));
    }
}
