// The desktop program itself (a RELEASE build, run straight from target/, not installed):
// it opens, loads the UI, reaches its engine, runs one turn with the demo agent, writes its
// log, and quits leaving nothing running.
//
//   node shell.mjs [path to promptly(.exe)]      default: ../target/release/promptly(.exe)
//
// A release build has no debugging hook of its own (PP_SHELL_DEBUG_PORT does nothing), so this
// drives the web view the way any WebView2 program can be driven from outside: the environment
// variable WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS opens its DevTools port. Windows only.
// Everything it makes is in one temporary folder (the app's data folder, a git project) that
// is removed at the end. The program is the only thing started, and it is ended whatever happens.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { attach } from "./lib/cdp.mjs";
import { engineCall } from "./lib/engine.mjs";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exe = resolve(process.argv[2] ?? join(appDir, "target", "release", process.platform === "win32" ? "promptly.exe" : "promptly"));
if (process.platform !== "win32") throw new Error("This check drives WebView2 and runs on Windows only.");
if (!existsSync(exe)) throw new Error(`There is no program at ${exe}. Build it first (scripts\\build-installer.ps1).`);

const steps = [];
async function step(name, fn) {
  const t = Date.now();
  process.stdout.write(`  ${name} … `);
  await fn();
  steps.push(name);
  console.log(`ok (${Date.now() - t} ms)`);
}

function freePort() {
  return new Promise((ok, fail) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
    s.on("error", fail);
  });
}

function listening(port) {
  return new Promise((ok) => {
    const c = net.connect(port, "127.0.0.1");
    c.on("connect", () => (c.destroy(), ok(true)));
    c.on("error", () => ok(false));
  });
}

/** Processes (by id) whose command line mentions the folder: the web view's helpers use it as their profile. */
function processesUsing(folder) {
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${folder.replace(/'/g, "''")}') } | ForEach-Object { $_.ProcessId }`;
  const out = execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" });
  return out.split(/\s+/).filter(Boolean).map(Number);
}

function makeProject(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), "# Demo\n");
  const git = (...a) => execFileSync("git", ["-c", "user.name=E2E", "-c", "user.email=e2e@example.test", ...a], { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "Initial commit");
}

async function main() {
  const root = mkdtempSync(join(tmpdir(), "pp-shell-e2e-"));
  const dataDir = join(root, "data");
  const project = join(root, "project");
  // Someone with Projects turned on: off, which is how a new app starts, there is no welcome.
  mkdirSync(join(dataDir, "shell"), { recursive: true });
  writeFileSync(join(dataDir, "shell", "promptly.json"), JSON.stringify({ projects: true }));
  makeProject(project);

  const hookPort = await freePort(); // PP_SHELL_DEBUG_PORT: must do nothing in a release build
  const cdpPort = await freePort(); // WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: how this script gets in
  let proc = null;
  let session = null;
  try {
    proc = spawn(exe, [], {
      stdio: "ignore",
      env: {
        ...process.env,
        PP_FAKE_PROVIDER: "1",
        PP_DATA_DIR: dataDir,
        PP_SHELL_DEBUG_PORT: String(hookPort),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort} --remote-allow-origins=http://127.0.0.1:${cdpPort}`,
      },
    });
    let exitCode = null;
    proc.on("exit", (c) => (exitCode = c ?? -1));
    console.log(`${exe}\ntemporary folder ${root}`);

    let page;
    let wsUrl;
    await step("the program opens a window and its web view starts", async () => {
      for (let i = 0; i < 200 && !page; i++) {
        if (exitCode !== null) throw new Error(`The program ended by itself with code ${exitCode}.`);
        try {
          ({ session, page } = await attach(cdpPort));
        } catch {
          await sleep(250);
        }
      }
      if (!page) throw new Error("The web view never opened.");
      let title = "";
      for (let i = 0; i < 50 && !title.includes("Promptly"); i++) {
        title = execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${proc.pid}).MainWindowTitle`], { encoding: "utf8" });
        if (!title.includes("Promptly")) await sleep(200);
      }
      if (!title.includes("Promptly")) throw new Error(`The program's window has the title "${title.trim()}".`);
    });

    await step("it loads the bundled UI (not a dev server) and is given its engine's address", async () => {
      await page.waitFor("the engine address", () => !!window.__PP_ENGINE__?.url, [], 30_000);
      const origin = await page.eval(() => location.origin);
      if (origin !== "http://tauri.localhost") throw new Error(`The page is at ${origin}.`);
      wsUrl = await page.eval(() => window.__PP_ENGINE__.url);
      await page.text("Welcome", 30_000);
    });

    await step("it reaches its engine: app.info answers with this build's version", async () => {
      const info = await engineCall(wsUrl, "app.info", {});
      const want = readFileSync(join(appDir, "Cargo.toml"), "utf8").match(/^version = "([^"]+)"/m)?.[1];
      if (info.version !== want) throw new Error(`app.info says ${info.version}; Cargo.toml says ${want}.`);
      const shell = await page.eval(() => window.__PP_SHELL__.info());
      if (shell.version !== want) throw new Error(`The shell says ${shell.version}; Cargo.toml says ${want}.`);
      if (info.data_dir !== dataDir) throw new Error(`The engine uses ${info.data_dir}, not the temporary folder.`);
    });

    await step("the release build ignores PP_SHELL_DEBUG_PORT", async () => {
      if (await listening(hookPort)) throw new Error(`Something listens on ${hookPort}.`);
    });

    await engineCall(wsUrl, "settings.update", { patch: { default_provider: "fake", default_access: "supervised", worktree_by_default: false } });

    await step("a project, a thread, and one turn with the demo agent (approve its file write)", async () => {
      // In the window the UI offers the system's folder dialog, which a script cannot use:
      // the project is added through the engine, then opened in the UI.
      await page.text("Choose a folder");
      const added = await engineCall(wsUrl, "projects.add", { path: project });
      await page.eval((id) => {
        location.hash = `#/p/${id}`;
        return true;
      }, added.id);
      await page.click("button", "New thread");
      await page.waitFor("the message box focused", () => document.activeElement?.id === "nt-message");
      await page.type("write notes.txt");
      await page.click("button", "Create and send");
      await page.waitFor("the thread", () => location.hash.startsWith("#/t/"));
      await page.text("Change a file?");
      await sleep(1000); // a request that has just come takes no key, so that typing cannot answer it
      await page.press("y", { alt: true });
      await page.text("Worked for");
      if (!existsSync(join(project, "notes.txt"))) throw new Error("notes.txt was not written");
    });

    await step("the page threw no errors", async () => {
      if (session.errors.length) throw new Error(session.errors.join("\n"));
    });

    await step("quitting (through the shell) ends the program and everything it started", async () => {
      await page.eval(() => {
        window.__PP_SHELL__.quit();
        return true;
      });
      session.close();
      session = null;
      for (let i = 0; i < 300 && exitCode === null; i++) await sleep(100);
      if (exitCode === null) throw new Error("The program was still running 30 seconds after quit().");
      await sleep(1500); // the web view's helpers follow
      const left = processesUsing(root);
      if (left.length) throw new Error(`Processes still running from this test: ${left.join(", ")}`);
    });

    await step("the log file exists, is small, and holds no message text or token", async () => {
      const logs = join(dataDir, "shell", "logs");
      const names = readdirSync(logs);
      const name = names.find((n) => /^run-\d{8}-\d{6}-\d+\.log$/.test(n));
      if (!name) throw new Error(`No log of the run in ${logs} (${names.join(", ")}).`);
      const text = readFileSync(join(logs, name), "utf8");
      for (const needle of ["engine started", "window opened", "page loaded", "turn started", "engine stopped", "the app ended"]) {
        if (!text.includes(needle)) throw new Error(`The log has no "${needle}":\n${text}`);
      }
      const token = new URL(wsUrl).searchParams.get("token");
      for (const secret of [token, "write notes.txt", "Written by the fake agent", "debugging port"]) {
        if (secret && text.includes(secret)) throw new Error(`The log contains "${secret.slice(0, 12)}…".`);
      }
      console.log(`\n--- ${name} (${statSync(join(logs, name)).size} bytes) ---\n${text.trimEnd()}\n---`);
    });

    console.log(`\n${steps.length} steps passed`);
  } catch (e) {
    // What the window showed when it failed, to see why.
    if (session) {
      const seen = await session
        .send("Runtime.evaluate", { expression: "`${location.href}\\n${document.body.innerText.slice(0, 1200)}`", returnByValue: true })
        .then((r) => r.result.value)
        .catch(() => "(the page could not be read)");
      e.message += `\n--- the page at that moment ---\n${seen}`;
    }
    throw e;
  } finally {
    if (session) session.close();
    if (proc && proc.exitCode === null) {
      try {
        execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        // Already gone.
      }
    }
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(root, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }
}

main().catch((e) => {
  console.error(`\nFAILED: ${e.message}`);
  process.exitCode = 1;
});
