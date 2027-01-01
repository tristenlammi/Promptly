// The core journey through the real engine and the built UI:
// add a project, start a thread, a write turn, approve, see the diff, rewind, commit,
// then sort the project into a tab, pin and archive it, and find it so after a restart.
//
//   cd app/e2e && npm test
//
// Needs: the engine built (cargo build -p pp-engine-bin) and the UI built (npm run build in
// app/ui), git, and Edge or Chrome. Everything it makes is in one temporary folder that is
// removed at the end; the engine and the browser are stopped whatever happens.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { launch } from "./lib/cdp.mjs";
import { engineCall, startEngine } from "./lib/engine.mjs";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const uiDir = join(appDir, "ui", "dist");

const steps = [];
async function step(name, fn) {
  const t = Date.now();
  process.stdout.write(`  ${name} … `);
  await fn();
  steps.push(name);
  console.log(`ok (${Date.now() - t} ms)`);
}

/** A small git repository to work in. Git's identity is given per command, never configured. */
function makeProject(dir) {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "README.md"), "# Demo\n\nA small project.\n");
  writeFileSync(join(dir, "src", "main.rs"), 'fn main() {\n    println!("hi");\n}\n');
  const git = (...args) => execFileSync("git", ["-c", "user.name=E2E", "-c", "user.email=e2e@example.test", "-c", "core.autocrlf=false", ...args], { cwd: dir, stdio: "pipe" }).toString();
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "Initial commit");
  return git;
}

async function main() {
  if (!existsSync(join(uiDir, "index.html"))) throw new Error("The UI is not built. Run `npm run build` in app/ui first.");
  const root = mkdtempSync(join(tmpdir(), "pp-e2e-"));
  const dataDir = join(root, "data");
  const project = join(root, "project");
  const profile = join(root, "browser");
  mkdirSync(dataDir);
  mkdirSync(project);
  mkdirSync(profile);
  const git = makeProject(project);

  let engine = null;
  let browser = null;
  try {
    engine = await startEngine({ appDir, dataDir, uiDir });
    // Setup, not under test: new threads use the scripted agent and ask before every change.
    await engineCall(engine.wsUrl, "settings.update", { patch: { default_provider: "fake", default_access: "supervised", worktree_by_default: false } });
    browser = await launch(profile);
    const page = browser.page;
    const sidePanel = (needle) => page.waitFor(`"${needle}" in the side panel`, (n) => document.querySelector('aside[aria-label="Side panel"]')?.innerText.includes(n), [needle]);

    console.log(`engine on port ${engine.port}, temporary folder ${root}`);

    await step("the UI loads from the engine and connects", async () => {
      await page.goto(`http://127.0.0.1:${engine.port}/?engine=${encodeURIComponent(engine.wsUrl)}`);
      await page.text("Welcome");
    });

    await step("add the project", async () => {
      await page.focus("Folder path");
      await page.type(project);
      await page.press("Enter");
      await page.waitFor("the project's page", () => location.hash.startsWith("#/p/"));
    });

    await step("new chat from the dialog (message box focused), Create and send", async () => {
      await page.click("button", "New chat");
      await page.waitFor("the message box focused", () => document.activeElement?.id === "nt-message");
      await page.type("write notes.txt");
      await page.click("button", "Create and send");
      await page.waitFor("the chat", () => location.hash.startsWith("#/t/"));
    });

    await step("the write turn asks first; Alt+Y approves", async () => {
      await page.text("Change a file?");
      await page.text("Written by the fake agent on turn 1.");
      await sleep(1000); // a request that has just come takes no key
      await page.press("y", { alt: true });
      await page.text("Worked for");
      if (!existsSync(join(project, "notes.txt"))) throw new Error("notes.txt was not written");
    });

    await step("the turn's footer opens its diff in the Changes panel", async () => {
      await page.click("button", "1 file changed");
      await sidePanel("Turn 1");
      await sidePanel("Written by the fake agent on turn 1.");
    });

    await step("a second turn edits the file, approved from the bar", async () => {
      await page.focus("Message");
      await page.type("edit notes.txt");
      await page.press("Enter");
      await page.text("Change a file?");
      await sleep(1000);
      await page.click("button", "Approve", { first: false });
      await page.waitFor("the second turn to end", () => document.body.innerText.split("Worked for").length - 1 >= 2);
      if (!readFileSync(join(project, "notes.txt"), "utf8").includes("[edited]")) throw new Error("notes.txt was not edited");
    });

    await step("rewind the files to before the second turn", async () => {
      await page.click("button", "Rewind to before this");
      await page.waitFor("the rewind dialog", () => !!document.querySelector('[role="dialog"]'));
      await page.click("button", "Rewind");
      await page.text("Rewound");
      const text = readFileSync(join(project, "notes.txt"), "utf8");
      if (text.includes("[edited]")) throw new Error("notes.txt still has the second turn's edit");
    });

    await step("stage and commit in the Git panel", async () => {
      // The top bar's Git button (the panel's own tab answers to a mouse press, not a click).
      await page.click("button", "Git", { first: true });
      await page.click("button", "Stage all");
      await page.waitFor("the staged list", () => !!document.querySelector('[aria-label="Staged changes"]'));
      await page.focus("Commit subject");
      await page.type("Add notes from the agent");
      await page.press("Enter", { ctrl: true });
      await page.text("Committed");
      const log = git("log", "--oneline", "-n", "1");
      if (!log.includes("Add notes from the agent")) throw new Error(`The commit is not in git: ${log}`);
    });

    await step("a tab, a pin and an archived project are still there after the engine restarts", async () => {
      await page.eval(() => {
        window.__keys = [];
        for (const type of ["keydown", "keyup", "focusin", "click"])
          document.addEventListener(type, (e) => window.__keys.push(`${type} ${e.key ?? ""} ${e.target.tagName} ${e.target.getAttribute?.("aria-label") ?? e.target.textContent?.slice(0, 20)}`), true);
      });
      const chooseFromMenu = async (item) => {
        // A dialog that is going away takes the focus with it, back to where it was before.
        await page.waitFor("the dialog to close", () => !document.querySelector('[role="dialog"]'));
        await page.eval(() => document.querySelector('button[aria-label="Actions for project"]').focus());
        await page.press("Enter");
        await page.waitFor("the project's menu", () => !!document.querySelector('[role="menu"]'));
        await page.waitFor(`"${item}" in the menu`, (n) => {
          const found = [...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent === n);
          found?.focus();
          return !!found && document.activeElement === found;
        }, [item]);
        await page.press("Enter");
        await page.waitFor("the menu to close", () => !document.querySelector('[role="menu"]'));
      };
      await page.click("button", "New tab");
      await page.focus("Name");
      await page.type("Work");
      await page.eval(() => document.querySelector('[role="dialog"] [role="checkbox"], [role="dialog"] input[type="checkbox"]').click());
      await page.click("button", "Create tab");
      await page.waitFor("the tab", () => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === "Work");
      await chooseFromMenu("Pin to the top");
      await page.waitFor("the pin", () => !!document.querySelector('[aria-label="Pinned"]'));
      await chooseFromMenu("Archive project");
      await page.waitFor("the archive", () => !!document.querySelector('[aria-label="Archived projects, 1"]'));

      await engine.stop();
      engine = await startEngine({ appDir, dataDir, uiDir });
      await page.goto(`http://127.0.0.1:${engine.port}/?engine=${encodeURIComponent(engine.wsUrl)}`);
      // The app opens on its start page, which leads to the archived ones too.
      await page.click("button", "1 archived project");
      await page.eval(() => document.querySelector('main[aria-label="Start"] a[href^="#/p/"]').click());
      await page.waitFor("the tab and the archive again", () => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === "Work" && !!document.querySelector('[aria-label="Archived projects, 1"]'));
      await page.eval(() => document.querySelector('[aria-label="Archived projects, 1"]').click());
      await chooseFromMenu("Bring back from the archive");
      await page.waitFor("the project back, with its pin", () => !!document.querySelector('[aria-label="Pinned"]') && !document.querySelector('[aria-label^="Archived projects"]'));
    });

    if (browser.session.errors.length) throw new Error(`The page threw:\n${browser.session.errors.join("\n")}`);
    console.log(`\n${steps.length} steps passed`);
  } catch (e) {
    // What the page showed when it failed, to see why.
    if (browser) {
      const seen = await browser.page
        .eval(() => `${location.hash}, with the focus on <${document.activeElement?.tagName}> ${document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent.slice(0, 60)}\nkeys: ${window.__keys?.join("; ")}\n${(document.querySelector('[role="dialog"]') ?? document.body).innerText.slice(-1500)}`)
        .catch(() => "(the page could not be read)");
      e.message += `\n--- the page at that moment ---\n${seen}`;
    }
    throw e;
  } finally {
    if (browser) await browser.close();
    if (engine) await engine.stop();
    // Our own temporary folder, by the exact path made above. The browser may hold its
    // profile for a moment after it exits.
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(root, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((ok) => setTimeout(ok, 250));
      }
    }
  }
}

main().catch((e) => {
  console.error(`\nFAILED: ${e.message}`);
  process.exitCode = 1;
});
