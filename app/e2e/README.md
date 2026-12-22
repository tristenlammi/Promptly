# End-to-end tests

The real engine with its scripted agent (`pp-engine --fake`) on a temporary data folder,
serving the built UI itself (`--ui-dir app/ui/dist`), driven in a headless Edge or Chrome.

```
cargo build -p pp-engine-bin          # from app/
npm run build                         # from app/ui
npm test                              # from app/e2e
```

No `npm install`: the suite has no dependencies. It talks to the browser over the Chrome
DevTools protocol with Node's own `WebSocket` and `fetch` (Node 22.4 or later), so there is no
Playwright and no browser download; it uses the Edge or Chrome already on the computer.

## What it does

`run.mjs`, the core journey, each step checked in the UI and, where it matters, on disk or in git:

1. the UI loads from the engine and connects;
2. add a project (a fresh git repository in the temporary folder);
3. a new thread from the New thread dialog, with its first message;
4. a `write` turn asks before changing a file; Alt+Y approves it; the file is on disk;
5. the turn's "1 file changed" opens its diff in the Changes panel;
6. a second turn (`edit`) is approved from the bar above the composer;
7. rewind the files to before the second turn: the edit is gone from disk;
8. stage and commit in the Git panel: the commit is in `git log`.
9. put the project in a new tab, pin it, archive it, restart the engine: all three are remembered.

Test setup that is not under test (the default agent and access) is sent to the engine
directly (`lib/engine.mjs`, `engineCall`).

## The desktop program (a release build)

`sides.mjs` checks the switch between Projects and Promptly in that same program, with a small
stand-in for a Promptly server: `node sides.mjs [program] [folder for pictures]`.

`shell.mjs` runs the built desktop program, straight from `target/release/` (not installed),
on a temporary data folder with the scripted agent, and checks that it opens a window, loads the
bundled UI, reaches its engine (and that `app.info` carries the version from `Cargo.toml`), runs
one turn, ignores `PP_SHELL_DEBUG_PORT`, writes its log without message text or the token, and
on `quit()` leaves no process behind. Windows only; needs the program built
(`scripts\build-installer.ps1`, or `cargo build -p pp-shell --release`):

```
npm run test:shell                    # from app/e2e
node shell.mjs path\to\promptly-projects.exe
```

A release build has no debugging hook, so it is driven through WebView2's own
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`. The UI offers the system's folder dialog in the window,
which a script cannot use, so the project is added through the engine. It is not part of
`scripts/check`, which does not build a release.

`update.mjs` checks how the app updates itself, with a stand-in server and a stand-in installer that
installs nothing: what it refuses, installing on request and at the next start. It needs a debug
build, the only kind that takes a test key (`npm --prefix ui run build`, then
`cargo build -p pp-shell`), and `rustc`: `node update.mjs [program]`.

## Cleaning up

Everything is made in one temporary folder (`pp-e2e-*` in the system's temp folder): the
engine's data, the project, the browser profile. Whatever happens, the browser and every process
it started are ended (`Browser.close`, then `taskkill /T` on Windows or the process group on
Linux), the engine is stopped by closing its standard input (killed after 10 s if it is still
there), and the folder is removed. Git's identity is passed per command; nothing is configured.

## Settings

| Variable | What |
|---|---|
| `PP_E2E_BROWSER` | The browser program, when Edge or Chrome is not in its usual place. |
| `PP_E2E_ENGINE` | The engine program, instead of `app/target/debug/pp-engine`. |

## Notes

- A failure prints what the page showed at that moment (the open dialog, else the page's text).
- The Changes/Files/Git/Preview tabs activate on a mouse press, which a script's `click()` does
  not make: the suite uses the top bar's buttons for them.
- Enter sent through the DevTools protocol in the New thread dialog's message box is handled
  (its default is prevented) but does not create the thread; Enter from a real keyboard does.
  The suite presses "Create and send". Not yet understood.
- Linux has not been run.
