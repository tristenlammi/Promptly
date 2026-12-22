# Rules for everyone building this app

You are one of many agents building this app at the same time, each on a different part, each
in a separate git worktree. Your work is merged with everyone else's afterwards by the
overseer. These rules are what makes that merge work. Read `app/README.md` first.

## 1. Stay in your own paths

Your brief names the paths you own. **Create and edit files only there.**

- Never edit another crate, another UI feature, `app/Cargo.toml`, `app/.cargo`,
  `app/README.md`, this file, or anything outside `app/`.
- Everything outside `app/` is an older, separate product. You may **read** it for ideas when
  your brief points you there. Never edit it, never build it, never run it.
- A new Rust dependency goes in **your crate's own** `Cargo.toml` with a version, not in the
  workspace's. `Cargo.lock` is not tracked for now; do not add it.
- A new npm dependency: add it to `ui/package.json` only if what is installed cannot do the
  job, and say so in your report.

## 2. The protocol is shared: add, never change

`crates/protocol` is everybody's contract. If you need something it lacks:

- Add it in **your area's module** only (`src/api/<your area>.rs`); a timeline change goes in
  your report as a request instead, unless your brief says you own it.
- Add only. Never rename, remove or change the meaning of anything that exists. A new field
  on an existing struct is `Option<..>` or `#[serde(default)]`.
- Params, results and event data are named structs (no bare `Vec`, no `()`), with
  `#[derive(Debug, Clone, Serialize, Deserialize, TS)]` and
  `#[ts(export, optional_fields = nullable)]` (enums: `#[ts(export)]`).
- Run `bash scripts/gen-protocol.sh` and commit what it writes under `ui/src/protocol/`.
- List every protocol change in your report.

If the contract seems wrong, do not work around it silently and do not redesign it: do the
smallest thing that works and say what you would change in your report.

## 3. What the code must be

- **Windows and Linux both.** No Windows-only or Unix-only code without the other half
  (`#[cfg(windows)]` beside `#[cfg(unix)]`). Paths with `std::path`, never string-joined.
  Relative paths that cross the socket use forward slashes. Child processes through
  `tokio::process`. Line endings: tolerate `\r\n` in anything you read.
- **Async Rust on tokio.** Nothing blocks the runtime: blocking work (SQLite, big file
  walks) goes through `tokio::task::spawn_blocking`.
- **Errors are sentences.** Anything that can reach the person (`ApiError::message`, a
  notice, a label) is a plain sentence someone who is not a programmer can act on. No
  `unwrap()`/`expect()` on anything that depends on the outside world (files, child
  processes, input from the socket); a handler never panics.
- **Nothing outlives the app.** Every child process is killed when what owns it is dropped
  (`kill_on_drop(true)`; on Windows also a job object, since killing a process there leaves
  its children running). No thread or task waits forever: everything that waits on the
  outside world has a time limit or a cancel.
- **Bounded.** Anything that grows with use (output buffers, scrollback, caches, lists read
  from disk) has a stated limit.
- **No credentials, no telemetry, no network of your own.** The app talks to nothing on the
  internet itself. Agent programs do, on the person's own sign-in. One exception, asked for by
  the owner: the person's own Promptly server, once they have typed its address
  (`shell/src-tauri/src/promptly/`).
- **Tests.** Unit tests beside the code, for the behaviour your brief lists. Tests use
  temporary folders they make themselves (`tempfile`), never the person's real projects,
  never this repository's own git state, never the network. A test that needs a real agent
  program is `#[ignore]` and says so.
- Small files with one job each. Doc comments say what a thing is for and what it promises,
  not how the code reads. No commented-out code, no `TODO` without what is missing.

## 4. Safety: this runs on a real person's computer

- **Never delete recursively** anything but a directory your own code made, under the
  engine's data folder or a temporary folder, named by an exact path you hold. Never a path
  that came over the socket, never a computed parent, never a glob.
- **Never write outside** the workspace you were given, the engine's data folder, or a
  temporary folder.
- Every path from the UI goes through `pp_rpc::paths::inside`.
- Never run `git push`, never `--force`, never rewrite history, never change the person's
  git configuration, in code or while you work.
- While you work: do not install global programs, do not change system settings, do not
  touch other worktrees or the main checkout, do not start long-running servers and leave
  them running.

## 5. The UI

- React + TypeScript (strict) + Vite + Tailwind. State that comes from the engine lives in
  the stores the foundation provides; talk to the engine only through the typed client
  (`ui/src/lib/engine`), never a raw socket.
- Types come from `ui/src/protocol` (generated). Never write a protocol type by hand.
- Your feature lives in `ui/src/features/<name>/`. Use the shared components in
  `ui/src/components/ui/` and the design tokens; do not restyle them or invent a second
  button. If a shared component is missing something, say so in your report.
- Every feature works against the mock engine (`npm run dev:mock`) with no real engine
  running, and has tests (`vitest`, Testing Library).
- Keyboard reachable, visible focus, sensible in both light and dark, usable at 900 px wide.
- The app should feel calm and fast: no layout jumps while text streams, long lists are
  virtualised, nothing blocks typing.

## 6. When you finish

1. Everything you own builds without warnings, and its tests pass. Run them, and paste the
   last lines of the output in your report.
   - Rust: `cargo fmt -p <your crate>`, `cargo clippy -p <your crate> --all-targets`,
     `cargo test -p <your crate>`. Build only your crate and what it depends on, never
     `--release`, never the whole workspace (many agents share this machine).
   - UI: `npm run typecheck`, `npm run lint`, `npx vitest run src/features/<name>`.
2. Commit your work on the branch your worktree is on, with a message that says what was
   built. Never push. Never commit to another branch.
3. Report, in this order: **what you built** (a short list); **how it was tested** (commands
   and their last lines); **what is not done or not verified** (be exact: "written but never
   run against the real program" is a finding, not a failure); **protocol changes**;
   **what you need from another area**; **what you would change**.

Honesty beats completeness. Something half-working that is reported as half-working is fine.
Something reported as done that is not costs everyone.
