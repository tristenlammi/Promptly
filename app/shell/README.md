# The desktop shell

`app/shell/` is the Tauri 2 app around everything else: **Promptly**
(`org.promptly.projects`, program `promptly`), crate `pp-shell` in `src-tauri/`.

One process holds both halves:

- **The engine** (`pp-engine`) runs inside the shell on Tauri's async runtime: the default data
  folder (the same rule as the `pp-engine` program: `%LOCALAPPDATA%\PromptlyProjects`,
  `$XDG_DATA_HOME/PromptlyProjects` or `~/.local/share/PromptlyProjects`), a port the system
  picks, a fresh random token. `PP_FAKE_PROVIDER=1` adds the scripted agent. `PP_DATA_DIR`
  (an absolute path) uses another data folder, for development and tests. If the engine
  cannot start, a plain system dialog says why and the app ends.
- **The window** shows the bundled UI. Before any of the page's scripts run, the shell sets
  `window.__PP_ENGINE__ = { url: "ws://127.0.0.1:<port>/ws?token=<token>" }` and
  `window.__PP_SHELL__` (below). Native title bar on both systems, at least 900×600, its size
  and place remembered in `<data folder>/shell/window.json` (and put back only if that place
  is still on a screen). The web view's own profile is `<data folder>/shell/webview`.

Around it: one copy at a time (a second launch brings the first forward and ends); a tray icon
with Open and Quit and the unread count in its tooltip; notifications sent from Rust.
**Closing the window quits the app**, unless a Promptly server is connected (below) or a repeat job is switched on: then it
stays in the tray, so that Promptly's messages still arrive and the job is done, and says so the first time.

**The switch at the top** shows Promptly, Projects (while it is on) or the Browser. Whether Projects
is on is `projects` in `shell/promptly.json`, settled at the first start (`promptly::settle`): on for
someone who has projects, off otherwise. Off, the app's own page is only its settings, repeat jobs
rest, and the projects can't be opened from other devices. Promptly is a separate application on the
person's own server; the app only shows its web interface, in a second web view laid over the
app's page below the strip (`src/promptly/`). Nothing of it happens until an address is typed.
The server's page is remote and treated as hostile: it is held to its one origin (single
sign-on aside), keeps its cookies in `<data folder>/shell/promptly/<server>`, gets neither
`__PP_ENGINE__` nor `__PP_SHELL__`, and may call a few harmless commands (`promptly/bridge.rs`),
the ones Promptly's own web app already knows. One of them opens the app's own settings at Browser or
Projects, which is where Promptly's Settings leads to. `e2e/sides.mjs` checks all of that in the real
program against a small stand-in server.

**This computer's models in Promptly** (`src/promptly/lend.rs`, the work is `crates/feed`).
Settings, General, "Connect this computer to your Promptly account" asks the server for a code and
opens Promptly's own page, where the person says yes. From then on the app keeps one outbound
line to that server and answers the chat messages its owner sends to these models, each in a
session of its own in an empty folder. The only tools it has are Promptly's own, which run on
the server (web search and the like); it is stopped at the first try to use anything of this
computer's. Each agent
has its own switch; only Claude Code and Codex are on at first (Google's terms for Antigravity
speak against use as a relay, and the settings say so). The key the server gave this computer
is in `<data folder>/shell/lend/models.json`; it opens that line and nothing else, and
disconnecting, there or here, ends it. The server's half is `backend/app/computer_models/`.

**These projects on the person's other devices** (`src/promptly/away.rs`, `crates/feed/src/away.rs`,
`crates/engine/src/away.rs`). Off until "Open these projects in Promptly" is switched on. The
same line then also carries this app's own page (`ui/away.html`) and what that page and the
engine say to each other. Promptly shows the page in a frame without an origin: it can call
neither Promptly's API nor the network, and speaks only through the page around it.

- **Who gets in is decided here.** Each device proves itself with a key its browser keeps and
  cannot read out, and the person says yes at this computer once per device, comparing a code
  each end works out from the device's key. A stolen Promptly password opens nothing. Devices are listed, and removed, in the settings;
  one not used for 90 days is forgotten.
- **What it may do is a list** (`PASSES` in the engine's `away.rs`), and everything not on it is
  refused by the engine itself: terminals, previews, writing files by hand, settings, adding or
  removing projects, connectors, and giving an agent full access. A new method has to be put on one side or the other, or a test
  fails. What an allowed device can do is still a lot: it writes to the agents and approves
  what they ask.
- **The server passes it on** and keeps nothing of it, but it can see it, as it can see the
  person's Promptly chats, and it serves the page the phone runs. Whoever took over the server
  itself could steer a device that is allowed, or slip in a key of their own while the person
  allows one: after such a thing, switch this off and remove the devices.
- **News** (an agent needs the person, finished, failed) goes out only while nobody has touched
  this computer for two minutes, follows each project's notification level, and is not sent
  while the chat is open on another device.

Quitting, by any route (the window's close button, Quit in the tray, `__PP_SHELL__.quit()`),
first stops the engine (every turn, agent session and terminal) and closes every terminal,
waiting at most 10 seconds, so no agent program or shell is left running.

## `window.__PP_SHELL__`

Declared in [`pp-shell.d.ts`](pp-shell.d.ts): copy it into the UI. Each method returns a
Promise; a refusal rejects with a sentence that can be shown as it is.

| Call | What it does |
|---|---|
| `pickFolder()` | The system folder dialog. The chosen path, or `null` if cancelled. |
| `pickFile()` | The system file dialog, for one file. The chosen path, or `null` if cancelled. Nothing is opened or read. |
| `browser.open(url)`, `browser.drive(op, args)`, `browser.state()`, `browser.show()` | The app's browser: a second window for the web (`src/browser.rs`), with its own cookies and sign-ins in `<data folder>/shell/browser`. `open` goes to an `http`/`https` address and resolves with what the page holds as text; `drive` does "snapshot", "click", "type", "back" or "screenshot" in it. No capability names that window, so a page there can call nothing of the shell's; it goes only to web addresses, opens no further windows, downloads nothing, and a password field is never typed into. |
| `notify(title, body, threadId?)` | A system notification, title cut to 80 characters and body to 300. A click brings the window forward and, with `threadId`, fires `pp-shell:open-thread` on `window` with `detail.threadId`. At most 6 in 30 s. |
| `openExternal(url)` | `http`/`https` only, in the default browser. At most 8 in 10 s. |
| `setBadge(count)` | Unread count: tray tooltip; a dot on the taskbar button on Windows; the launcher count on Linux desktops that show one. `0` clears it. |
| `info()` | `{ version, platform }`. |
| `setOpenAtLogin(on)` / `getOpenAtLogin()` | Windows: the per-user Run list. Linux: an XDG autostart entry. |
| `quit()` | Quit as above. |

The page is not given Tauri's own JavaScript API (`withGlobalTauri` is off); the object above
is all it gets.

## Which page is bundled: the UI or the fallback

`tauri.conf.json` says `frontendDist: "../../ui/dist"` (the built UI). Until `app/ui` is built
there is nothing there, so the shell carries a small stand-in page, [`fallback/`](fallback/):
it connects to the engine, shows `app.info` and `providers.list`, and has a button for every
`__PP_SHELL__` call.

How the choice is made, exactly: `src-tauri/build.rs` looks for `app/ui/dist/index.html`
(`src/frontend.rs`).

- **There:** nothing changes; `tauri.conf.json` is used as written.
- **Not there:** the build sets `TAURI_CONFIG` (the JSON Tauri merges over `tauri.conf.json`)
  to `{"build":{"frontendDist":"../fallback"}}`, merged into whatever `TAURI_CONFIG` was
  already set. It sets it both for Tauri's build step and, with `cargo:rustc-env`, for
  `tauri::generate_context!`, which reads it while compiling.

The build script runs again when `ui/dist` appears or changes (it watches `ui/` while `dist`
is missing, `ui/dist` once it exists), so building the UI and then `cargo build` picks it up.

The Tauri CLI checks `frontendDist` itself before it builds, so with the CLI and no built UI
say so on the command line (see below).

## Run it in development

From `app/`:

```
# The bundled page (the built UI, or the fallback): the same as an installed app.
cargo run -p pp-shell

# With the scripted agent and a throwaway data folder (PowerShell; use export on Linux):
$env:PP_FAKE_PROVIDER = "1"; $env:PP_DATA_DIR = "$env:TEMP\pp-dev"; cargo run -p pp-shell
```

With the UI's dev server (hot reload), from `app/shell/src-tauri`:

```
cargo tauri dev                # runs `npm run dev` in app/ui, then the app on http://localhost:5173
```

or by hand: `npm run dev` in `app/ui`, then `cargo run -p pp-shell --no-default-features` from
`app/`. The crate's default feature `custom-protocol` is what makes a plain `cargo build`
bundle the page; without it Tauri loads `devUrl` (`http://localhost:5173`) instead. `cargo
tauri dev` turns it off by itself.

On Windows, a **debug** build opens the web view's remote debugging port when
`PP_SHELL_DEBUG_PORT=<port>` is set, so a driver (Chrome DevTools Protocol) can attach. A
release build never does (the code is behind `cfg(debug_assertions)`; the variable is not even
read). Or run `app/scripts/dev.ps1` / `dev.sh`, which do all of the above in one command.

## Logs

Every run writes a file of its own, `run-<when, UTC>-<process>.log`, in
`<data folder>/shell/logs/`, or in the folder `PP_LOG_DIR` names: `scripts/run.ps1` sets that to
`app/.logs/`, beside the source. The newest 12 files are kept, 5 MB each at most. `src/logs.rs`.
**`node scripts/logs.mjs`** (from `app/`) says of the last runs how each ended and what went wrong
in it. A debug build also writes to standard error and honours `RUST_LOG`; a release build always
logs `info` and above and ignores `RUST_LOG`.

What is in it: start and stop, the engine's port (not its token), the data folder's path, turns
beginning and ending, refused and failed requests, failed turns, a panic's place and backtrace,
and the page's own errors (`report()`). A run's last line is "the app ended"; without it the run
crashed or was killed, and the next run's log says so. What must never be in it: prompts, answers,
file contents, tokens. The text of an error may come from an agent's program, so it goes through
`pp_engine::redact::for_log`, which hides what looks like a key and cuts it short. One warning
would print a whole line of an agent's output (`pp_provider::process::lines`); the shell switches
it off (`FILTER_DEFAULT`; a test checks it never reaches the file). Anyone adding a log call: no content, ever.

## The browser side

`src/web/` is compiled on Windows and a Mac with the feature `browser` (on by default); anywhere else
`src/web_none.rs` stands in for it and the switch has no Browser. To check the other way:
`cargo check -p pp-shell --no-default-features --features custom-protocol`.

## Build an installer

`app/scripts/build-installer.ps1` (Windows) or `build-installer.sh` (Linux) do this; by hand,
from `app/shell/src-tauri`, with the `cargo tauri` CLI (`cargo install tauri-cli --version
"^2" --locked`):

```
cargo tauri build              # runs `npm run build` in app/ui first (needs `npm ci` once)
```

- Windows: an NSIS installer (per-user, no admin), in
  `app/target/release/bundle/nsis/Promptly_<version>_x64-setup.exe`. The first build
  downloads NSIS (Tauri does it).
- Linux: `.deb` and AppImage, in `app/target/release/bundle/{deb,appimage}/`.

The version is `version` in `app/Cargo.toml`: `tauri.conf.json` deliberately has none, so Tauri
takes it from the crate, and `info()`, the engine's `app.info` and the file name follow.

### The Windows installer

- **Per user, no elevation** (`installMode: currentUser`): installs to
  `%LOCALAPPDATA%\Promptly`, a Start menu entry "Promptly", an uninstall entry
  under the user's own "Installed apps". No administrator prompt.
- **From Promptly Projects** (0.3.7 and before): `installer-hooks.nsh` finds that install, closes it
  and, once the new one is in place, runs its uninstaller. The data folder is the same one.
- **The Passwords extension** goes in beside the program (`installer.conf.json`).
- **Unsigned**: Windows SmartScreen shows "Windows protected your PC"; "More info", then "Run
  anyway".
- **The web view (WebView2)**: `downloadBootstrapper`. The installer carries a small
  bootstrapper that downloads the WebView2 runtime if the computer has none. Windows 11 and
  current Windows 10 already have it, so nothing is downloaded there. A computer with no WebView2
  *and* no internet cannot finish the install. (The alternatives, `embedBootstrapper`,
  `offlineInstaller` and `fixedRuntime`, add 2 to 180 MB; not chosen.)
- **Uninstall** removes the program, its shortcuts and its registry entries, and nothing else.
  The person's data folder, `%LOCALAPPDATA%\PromptlyProjects` (database, settings, window place,
  web view profile, logs), is never touched: it is a different folder from the install folder,
  and Tauri's own "Delete the application data" checkbox in the
  uninstaller (off by default) only deletes folders named after the app's identifier
  (`%APPDATA%\org.promptly.projects`, `%LOCALAPPDATA%\org.promptly.projects`), which this app does
  not use. To delete the data too, delete the data folder by hand.

While the UI is not built, bundle the fallback page instead:

```
cargo tauri build --config '{"build":{"frontendDist":"../fallback","beforeBuildCommand":""}}'
```

(or put that JSON in a file and pass the file's path to `--config`).

Icons are generated from [`icon.svg`](icon.svg):
`cargo tauri icon ../icon.svg` in `src-tauri`, then delete the `android/`, `ios/`, `Square*`,
`StoreLogo`, `64x64` and `icon.icns` outputs (only the files listed in `tauri.conf.json` are
used). The browser's and Projects' own icons, for their windows and the taskbar's list, come from
[`browser.svg`](browser.svg) and [`projects.svg`](projects.svg) the same way, each into another
folder (`-o`): only its `icon.ico` is kept, as `icons/browser.ico` and `icons/projects.ico`.

### Linux build machine

Packages a Linux build needs (Debian/Ubuntu names):

```
sudo apt install build-essential curl wget file pkg-config libssl-dev \
  libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev
```

Fedora: `webkit2gtk4.1-devel gtk3-devel libappindicator-gtk3-devel librsvg2-devel
openssl-devel libxdo-devel`, plus the C toolchain. The `.deb` depends on
`libwebkit2gtk-4.1-0`, `libgtk-3-0` and `libayatana-appindicator3-1`.

### Mac

There is no Mac to build on: GitHub's are the build machine (`.github/workflows/mac.yml`, on each
push to `mac-app` and `main` that touches `app/`). It runs the Rust tests, the UI's checks and the
core journey, builds `Promptly.app` and the `.dmg`, opens the app as the Finder does
(`scripts/mac-open.sh`), uses it with the keys, the menus and the Dock in front of a stand-in for a
server (`scripts/mac-use.sh`) and keeps the pictures. From macOS 14, for Apple silicon.

The app is signed "ad hoc", which a Mac needs to run it at all. On another Mac it opens only after
the person allows it in System Settings, Privacy & Security; and as each build counts as another
program, the keychain asks again after every update. Both end with an Apple Developer account.

**To hand it out:** push, wait for "Mac app" to pass, then `node app/scripts/publish-mac.mjs`. It takes
the `.dmg` of the run that passed on exactly this code and puts it in `frontend/public/downloads/`
(`Promptly.dmg` and `PromptlyMac.json`), where the Install apps page offers it. It does not update
itself: people download the next one by hand.

The browser side runs on Apple's own engine (`src-tauri/src/web/mac/`). Its checks are in
`scripts/mac-browse.mjs`, on macOS 15 and 26. What differs from Windows there:

- **Extensions** (the vault, the ad blocker) need macOS 15.4, the newest ad blocker rules Safari 18.6.
  They have no bookmarks and history of their own there, so the app answers for both (`extras.rs`).
- **The ad blocker's rules** are made by the engine, which takes up to a minute the first time. Until
  Safari 26.4 it gives them only to web views that are there by then; `extend::ruled` does the rest.
- **What is picked in a page's login menu**, or in its bar for a new login, is finished in the
  Passwords panel: one click more.
- **Sites** cannot ask where you are or send notifications, and a shared screen has no sound.

What the system does in another way:

- **Programs** (`pp_proc::take_login_path`): the Dock gives an app next to no `PATH`, so the
  person's shell is asked for theirs at the start, for at most 5 seconds.
- **Ending**: ⌘Q, the Dock and shutting down do not ask the app first, so the engine is stopped in
  `lifecycle::exiting`. After a crash a small watchdog beside each agent ends it
  (`crates/proc/src/parent_death_mac.rs`).
- **The window**: its three buttons stand in the page's own top row, which is the title bar
  (`as_on_a_mac` in `window.rs`). Closing it leaves the app running, and the Dock opens it again.
- **The menus** at the top of the screen (`menubar.rs`). A key that stands in one never reaches a
  page, so `ui/src/lib/keys/reserved.ts` lists them and a test holds the app's own keys against it.
- **What a page keeps** (the sign-in) goes by a number, not a folder: `window::store` makes one of
  the folder it would have been.
- **What the web view leaves to the app**: downloads, printing, the microphone and the camera
  (`as_on_a_mac` in `promptly/mod.rs`), and noticing that a server is gone (`mac/loads.rs`).
- **The system itself** is asked in `src-tauri/src/mac/`: notifications, opening at sign-in (the
  list of login items), pictures of a page and where the three buttons stand. The number on the
  Dock shows only once the person has allowed notifications, so the first number asks too.
- **Not there**: a page cannot ask where the person is (Maps), as the web view has no way for it.
- **Icons**: `icon.icns` is made from `mac.svg`, and `menubar.png` from `menubar.svg`.
- **What plugins sign in with** is in the keychain (`crates/engine/src/plugins/keychain.rs`).
- **Git**: without Apple's developer tools `/usr/bin/git` only opens a window that offers them, so
  it is not run (`crates/proc/src/mac_git.rs`).

## Security

The page is local and bundled, but the shell treats it as able to be wrong:

- **Capabilities** (`src-tauri/capabilities/main.json`): the main window may call the shell's
  own eight commands and nothing else. No core Tauri permission (windows, events, webviews,
  paths, ...) and no plugin is granted. `build.rs` names the commands, so every call is
  checked against the capability, local page or not.
- **Content-Security-Policy**: scripts only from the app itself (`script-src 'self'`, plus the
  hashes Tauri adds for its own); styles from the app (inline styles allowed, which React needs);
  connections to the app, Tauri's IPC, `ws://127.0.0.1:*`, `http://127.0.0.1:*` (the engine) and
  `http://localhost:*`; frames only from `http://localhost:*` and `http://127.0.0.1:*` (the Preview
  panel shows the person's dev server); images from the app, `data:` and `blob:`; no objects,
  forms or `<base>`.
  No remote script can load.
- **Navigation**: the window only ever shows the app's own origin (`http://tauri.localhost` on
  Windows, `tauri://localhost` on Linux, and `http://localhost:5173` in a dev build). A
  whole-window navigation anywhere else is refused; an `http`/`https` one opens in the system
  browser instead. A request for a new window never makes one (web links go to the browser).
  The start-up script does nothing on any other origin, so the engine's token is never given
  to another page.
- **No command takes a path** to read, write or run. `pickFolder` only returns the path the
  person chose. `openExternal` takes `http`/`https` links without credentials, opened through
  the system (ShellExecute on Windows, never a command line). Notification text is cut to size
  and made one line; thread ids are letters, digits, `-` and `_` only. Notifications and links
  are rate-limited.
- The engine listens on 127.0.0.1 only and refuses a connection without its token or from a
  page origin that is not the app's (its own check, in `pp-engine`).

## New versions

Promptly servers hand out the Windows installer on their Install apps page, and the installed app
updates itself from the server it is connected to (`src/update/`). It asks for
`/downloads/PromptlyProjects.json` shortly after it opens, when a server is connected, and every
six hours. A newer version is downloaded quietly, and put in place when the app is next started,
before anything is open, or at once when the person chooses "Restart to update". Work that is
going on is never cut short by itself. An installer that did not work is not started by itself a
second time. "Update by itself" under Settings, About turns all of it off.

The server is trusted with nothing. An installer counts only when it is signed with the owner's
key, whose public half (`src-tauri/update-key.pub`) is built into the app, and its version is the
one named in the signature, so an old release cannot be passed off as new. While `update-key.pub`
is empty, or a version was published without a signature, the app only says that there is a newer
version and opens the install page. A copy run from `target/` is never updated.

**Once, by the owner:** `app/scripts/make-update-key.ps1` makes the key. The private half stays
in the owner's user folder and must never be committed or shared; without it installed apps
cannot be updated again. The first version built with the key has to be installed by hand.

**For each version:** `app/scripts/release.ps1 0.2.0` sets the version, builds, signs (it asks
for the key's password) and copies the installer to `frontend/public/downloads/`. Servers have it
after their next update. `scripts/publish.mjs --to <folder>` puts it somewhere else, which is all
that changes if this app moves to a repository of its own.

`app/e2e/update.mjs` checks all this with a stand-in server and installer.

## Not here yet

- **Not signed**, on either system: Windows SmartScreen will warn about the installer. Signing
  needs a **Windows code-signing certificate** (an OV or EV certificate from a certificate
  authority, or a cloud signing service such as Azure Trusted Signing) that only the owner can
  buy; then `bundle.windows.signCommand` or `certificateThumbprint` in `tauri.windows.conf.json`
  and the certificate as a secret in CI. Nothing in the repository signs anything.
- **No updates on Linux**: a new version is installed over the old one by hand there.
- No custom title bar (native decorations on both systems for now).
- Linux has been compiled (`cargo check` in a Debian 12 container) but never run: notifications
  through `notify-rust`, the folder dialog through GTK, the XDG autostart entry, the launcher
  badge and the place of the two web views are untried. On Linux the tray needs AppIndicator and shows no
  tooltip, so the unread count shows only where the desktop has a launcher badge.
- On Linux, a notification's click is waited for on a thread until the desktop closes the
  notification; the notification limit bounds how many there are.
- The installed app on Windows sends notifications under its own id (from the installer's
  Start menu entry); a copy run from `target/` borrows PowerShell's, so its toasts say
  "Windows PowerShell".
- The single-instance lock is per user and does not know about `PP_DATA_DIR`: a development
  copy and an installed copy cannot run at the same time.
