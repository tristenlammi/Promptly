// A headless Edge or Chrome, driven over the DevTools protocol with Node's own WebSocket.
// Only what the journey needs: open a page, run script in it, type, press keys, wait.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** The browser to use: PP_E2E_BROWSER, else the usual places on Windows, Mac and Linux. */
export function findBrowser() {
  const env = process.env.PP_E2E_BROWSER;
  if (env) return env;
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ]
        : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("No Edge or Chrome found. Set PP_E2E_BROWSER to the browser's program.");
  return found;
}

/** Starts the browser on its own temporary profile and connects to its first page. */
export async function launch(profileDir) {
  const proc = spawn(
    findBrowser(),
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--window-size=1400,900",
      "about:blank",
    ],
    // Its own process group on Linux, so the whole tree can be ended.
    { stdio: "ignore", detached: process.platform !== "win32" },
  );
  const portFile = join(profileDir, "DevToolsActivePort");
  let port = null;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    if (existsSync(portFile)) port = Number(readFileSync(portFile, "utf8").split("\n")[0]);
  }
  if (!port) {
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        // Already gone.
      }
    } else proc.kill("SIGKILL");
    throw new Error("The browser did not open its debugging port in 10 seconds.");
  }
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === "page");
  const browserWs = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
  const session = await connect(page.webSocketDebuggerUrl);
  await session.send("Page.enable");
  await session.send("Runtime.enable");
  return { proc, session, page: new Page(session), close: () => closeBrowser(proc, session, browserWs) };
}

/**
 * Stops the browser and every process it started. Killing only the program leaves its
 * renderers and helpers running on Windows, so: ask it to close, wait, then end the whole
 * tree (`taskkill /T` on Windows, the process group elsewhere).
 */
async function closeBrowser(proc, session, browserWs) {
  session.close();
  const exited = () => proc.exitCode !== null || proc.signalCode !== null;
  try {
    const b = await connect(browserWs);
    b.send("Browser.close").catch(() => {});
    for (let i = 0; i < 50 && !exited(); i++) await sleep(100);
    b.close();
  } catch {
    // Already gone, or not answering: the tree is ended below.
  }
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // Nothing left to end.
    }
  } else if (!exited()) {
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      proc.kill("SIGKILL");
    }
  }
  for (let i = 0; i < 50 && !exited(); i++) await sleep(100);
}

/**
 * Attaches to a page already open on a debugging port, e.g. the desktop app's web view (a debug
 * build of `pp-shell` with `PP_SHELL_DEBUG_PORT`). Leaves the program running.
 */
export async function attach(port, which = () => true) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === "page" && which(t.url));
  if (!page) throw new Error(`No page on port ${port}.`);
  const session = await connect(page.webSocketDebuggerUrl);
  await session.send("Runtime.enable");
  return { session, page: new Page(session) };
}

/** One DevTools connection: numbered calls, and the console errors seen. */
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = () => fail(new Error("Couldn't connect to the browser."));
  });
  let next = 1;
  const waiting = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) {
      const { ok, fail } = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) fail(new Error(msg.error.message));
      else ok(msg.result);
    } else if (msg.method === "Runtime.exceptionThrown") {
      errors.push(msg.params.exceptionDetails?.exception?.description ?? msg.params.exceptionDetails?.text);
    }
  };
  return {
    errors,
    send(method, params = {}) {
      const id = next++;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((ok, fail) => waiting.set(id, { ok, fail }));
    },
    close() {
      ws.close();
    },
  };
}

/** Helpers the journey reads like a person would: by role and accessible name. */
export class Page {
  constructor(session) {
    this.s = session;
  }

  async goto(url) {
    await this.s.send("Page.navigate", { url });
  }

  /** Runs a function in the page with JSON arguments; returns its JSON result. */
  async eval(fn, ...args) {
    const r = await this.s.send("Runtime.evaluate", {
      expression: `(${fn})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  /** Waits until `fn` (run in the page) returns something truthy; returns it. */
  async waitFor(what, fn, args = [], timeoutMs = 20_000) {
    const end = Date.now() + timeoutMs;
    let last;
    while (Date.now() < end) {
      try {
        last = await this.eval(fn, ...args);
        if (last) return last;
      } catch (e) {
        last = e.message;
      }
      await sleep(150);
    }
    throw new Error(`Timed out waiting for ${what}${last ? ` (last: ${String(last).slice(0, 200)})` : ""}`);
  }

  /** Waits for visible text anywhere on the page. */
  text(needle, timeoutMs) {
    return this.waitFor(`the text "${needle}"`, (n) => document.body.innerText.includes(n), [needle], timeoutMs);
  }

  /** Clicks the last element with this role and accessible name (aria-label or text). */
  async click(role, name, { first = false } = {}) {
    await this.waitFor(
      `${role} "${name}"`,
      (role, name, first) => {
        const sel = role === "button" ? "button,[role=button]" : `[role=${role}]`;
        const usable = [...document.querySelectorAll(sel)].filter((el) => !el.disabled && el.getClientRects().length);
        const label = (el) => (el.getAttribute("aria-label") || el.textContent || "").trim();
        // An exact name wins over one that only starts with it ("Rewind" vs "Rewind to here").
        const exact = usable.filter((el) => label(el) === name);
        const all = exact.length ? exact : usable.filter((el) => label(el).startsWith(name));
        const el = first ? all[0] : all[all.length - 1];
        if (!el) return false;
        el.scrollIntoView({ block: "center" });
        el.click();
        return true;
      },
      [role, name, first],
    );
  }

  /** Focuses a field by its aria-label or placeholder. */
  async focus(name) {
    await this.waitFor(
      `the field "${name}"`,
      (name) => {
        const el = [...document.querySelectorAll("input,textarea")].find(
          (e) => e.getAttribute("aria-label") === name || e.getAttribute("placeholder") === name || e.labels?.[0]?.textContent?.trim() === name,
        );
        if (!el) return false;
        el.focus();
        return document.activeElement === el;
      },
      [name],
    );
  }

  /** Types into whatever has the focus, as if from the keyboard. */
  async type(text) {
    await this.s.send("Input.insertText", { text });
  }

  /** Presses one key, e.g. press("Enter"), press("y", { alt: true }), press("Enter", { ctrl: true }). */
  async press(key, { alt = false, ctrl = false, shift = false } = {}) {
    const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
    const code = key.length === 1 ? `Key${key.toUpperCase()}` : key;
    const keyCode = key === "Enter" ? 13 : key === "Escape" ? 27 : key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
    const base = { key, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
    // Enter carries its text (so a form submits); a chord with a modifier carries none.
    const text = key === "Enter" && !ctrl && !alt ? { text: "\r", unmodifiedText: "\r" } : {};
    await this.s.send("Input.dispatchKeyEvent", { type: text.text ? "keyDown" : "rawKeyDown", ...base, ...text });
    await this.s.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }
}
