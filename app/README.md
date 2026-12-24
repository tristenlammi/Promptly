# Promptly for the desktop

One app, called Promptly, with three sides and a switch between them at the top:

- **Promptly**: the person's own server, in its own window.
- **Browser**: tab groups, pages side by side, the Passwords vault built in, and an AI chat beside
  the page. Windows only so far: it needs WebView2.
- **Projects**: building software with the AI coding agents the person has installed and signed in
  to (Claude Code, Codex, Antigravity CLI and others). It works in folders on this computer.
  **Off until it is turned on** in Settings, General; on for people who already have projects.
  By itself it asks the public npm package list one thing: the newest version of each agent that
  is installed (`crates/providers/src/newest.rs`), so it can say when one is out of date.

The engine runs whether Projects is on or not: the chat beside a page uses it too.

The app was called Promptly Projects up to 0.3.7. What people never see keeps that name, so that
installed copies update themselves and find their data: the identifier `org.promptly.projects`, the
data folder `PromptlyProjects`, the signing key's file and the two download names.

Everything for this app lives under `app/`, except the Passwords extension it carries
(`passwords/extension`, built with `--app`).

## How it fits together

```
 ┌─────────────── desktop shell (Tauri) ───────────────┐
 │  window: the UI (React), bundled                    │
 │        │  WebSocket on 127.0.0.1, token             │
 │  engine (Rust): database, threads, turns, the API   │
 │        │  child processes, their own protocols      │
 │  providers: claude · codex · antigravity · opencode ... │
 └─────────────────────────────────────────────────────┘
```

- **UI** (`ui/`): React + TypeScript + Vite. Talks to the engine only through the socket, so
  it runs the same in the app's window and in a plain browser tab during development.
- **Engine** (`crates/engine`): owns the SQLite database, runs each thread's agent session,
  serves the API. `pp-engine` (`crates/engine-bin`) is the engine with no window.
- **Providers** (`crates/provider-*`): one adapter per agent program. An adapter starts the
  vendor's own program as a child process and translates its stream into the app's timeline.
  The person's sign-in belongs to that program; the app never sees a credential.
- **Workspace** (`crates/git`, `checkpoints`, `terminal`, `files`): what the person does in a
  project's folder besides talking to an agent.

## The contract

`crates/protocol` is the single source of truth for everything that crosses the socket and
for the timeline's vocabulary (thread, turn, item). The UI's TypeScript is generated from it:

```
bash scripts/gen-protocol.sh      # after any change to crates/protocol
```

`crates/rpc` is what lets an area serve its methods without knowing the engine (`Router`,
`Events`, `Workspaces`, `paths::inside`). `crates/provider` is what an agent adapter
implements (`Provider`, `AgentSession`, `AgentEvent`) and the rules it holds to.

## Layout and who owns what

| Path | What | 
|---|---|
| `crates/protocol` | The wire contract. One module per area under `src/api/`. |
| `crates/rpc` | Router, events, workspace lookup, safe paths. |
| `crates/provider` | The provider traits and rules. |
| `crates/provider-fake` | A scripted agent: tests, UI development, demos. |
| `crates/provider-claude` | Claude Code. |
| `crates/provider-codex` | Codex. |
| `crates/provider-acp` | Any Agent Client Protocol agent: Antigravity CLI, OpenCode, Copilot. |
| `crates/providers` | The registry and `providers.*`. |
| `crates/feed` | The line to the person's own Promptly account: this computer's models in its chats (with Promptly's tools, none of this computer's), and these projects on their other devices. |
| `crates/store` | SQLite: schema in `migrations/`. |
| `crates/engine` | Sessions, threads, turns, the socket server; serves `app`, `settings`, `projects`, `threads`, `turns`, `checkpoints`. |
| `crates/engine-bin` | `pp-engine`. |
| `crates/git` | `git.*`, and worktrees for threads. |
| `crates/checkpoints` | Saved points: take, diff, restore. |
| `crates/terminal` | `terminal.*`. |
| `crates/files` | `files.*`. |
| `ui/` | The UI. Features under `ui/src/features/<name>/`. |
| `shell/` | The Tauri desktop shell. |
| `e2e/` | Tests through the real engine and UI. |
| `docs/` | Notes for people building it. `docs/AGENTS.md` is the rule book. |

## Build, run and test

You need, once: [Rust](https://rustup.rs) (1.90 or later; on Windows with the Visual Studio C++
build tools), Node.js 22.4 or later, and the Tauri command line tool:

```
cargo install tauri-cli --version "^2" --locked
```

On Linux also the packages listed in [`shell/README.md`](shell/README.md) ("Linux build machine").
Every command below is run from `app/`. The first Rust build takes several minutes.

**Run it in development** (the UI reloads as you edit it; installs the UI's packages first if
they are missing):

```
scripts\dev.ps1                   # Windows
scripts/dev.sh                    # Linux
```

**Try it with the demo agent**: a scripted agent that needs no sign-in, and a throwaway data
folder, so nothing real is touched (the folder is removed when the app closes):

```
scripts\dev.ps1 -Fake
scripts/dev.sh --fake
```

**Run the checks** a release should pass: Rust formatting and tests, the UI's typecheck, lint,
tests and build, and the end-to-end journey through the real engine and the built UI (needs
Edge or Chrome, and git). It runs every step, prints a summary and fails if any step did:

```
scripts\check.ps1                 # add -Quick to skip the end-to-end step
scripts/check.sh                  # add --quick to skip it
```

**Release a new version** (Windows; what installed apps update themselves to, see "New versions" in
[shell/README.md](shell/README.md)):

```powershell
scripts\release.ps1 0.2.0
```

**Build the installer** (a release build: slow the first time):

```
scripts\build-installer.ps1       # Windows: target\release\bundle\nsis\Promptly_<version>_x64-setup.exe
scripts/build-installer.sh        # Linux: .deb and AppImage under target/release/bundle/
```

The Windows installer installs for the current user only (no administrator rights), is not
signed (Windows SmartScreen warns about it), and puts the program in
`%LOCALAPPDATA%\Promptly`. The person's data (database, settings, logs) is in
`%LOCALAPPDATA%\PromptlyProjects` and the uninstaller never removes it. More in
[`shell/README.md`](shell/README.md).

The version is set in one place: `version` in `Cargo.toml` (the workspace). The window's
`info()`, the engine's `app.info` and the installer's file name all follow it.

Smaller pieces:

```
cargo test --workspace            # everything in Rust
cargo test -p pp-git              # one crate
bash scripts/gen-protocol.sh      # regenerate ui/src/protocol
```

`ci/github-actions.yml` is the build on Windows and Ubuntu (checks, then the bundles, kept as
artifacts). It is not active: the checks run by hand for now (see above).
