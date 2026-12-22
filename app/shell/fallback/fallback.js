// The shell's stand-in page (used while app/ui is not built). Plain script, no build step.
// It connects to the engine at window.__PP_ENGINE__.url, asks app.info and providers.list,
// and has a button for each window.__PP_SHELL__ call. Everything it shows is also written to
// the console ("[fallback] ..."), so a debugger attached to the web view can read it.
"use strict";

(function () {
  const $ = (id) => document.getElementById(id);
  const logBox = $("log");

  function log(line, data) {
    const text = data === undefined ? line : `${line} ${JSON.stringify(data)}`;
    console.log(`[fallback] ${text}`);
    logBox.textContent = `${new Date().toLocaleTimeString()}  ${text}\n${logBox.textContent}`.slice(0, 20000);
  }

  function show(id, value) {
    $(id).textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  }

  // ---- The engine ------------------------------------------------------------------------

  const engine = window.__PP_ENGINE__;
  let socket = null;
  let nextId = 1;
  const waiting = new Map();

  function request(method, params) {
    return new Promise((resolve, reject) => {
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        reject(new Error("not connected"));
        return;
      }
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params: params || {} }));
      setTimeout(() => {
        if (waiting.delete(id)) reject(new Error(`${method}: no answer in 10 s`));
      }, 10000);
    });
  }

  async function ask(method, box) {
    try {
      const result = await request(method, {});
      show(box, result);
      log(`${method} ok`, result);
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      show(box, `error: ${message}`);
      log(`${method} error`, message);
    }
  }

  function connect() {
    if (!engine || typeof engine.url !== "string") {
      show("status", "no engine address (window.__PP_ENGINE__ is missing)");
      log("no window.__PP_ENGINE__");
      return;
    }
    show("status", "connecting…");
    socket = new WebSocket(engine.url);
    socket.onopen = () => {
      show("status", "connected");
      log("engine connected");
      ask("app.info", "app-info");
      ask("providers.list", "providers");
    };
    socket.onmessage = (event) => {
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }
      if (typeof frame.id === "number" && waiting.has(frame.id)) {
        const { resolve, reject } = waiting.get(frame.id);
        waiting.delete(frame.id);
        if (frame.error) reject(new Error(`${frame.error.code}: ${frame.error.message}`));
        else resolve(frame.result);
      }
    };
    socket.onclose = (event) => {
      show("status", `closed (${event.code})`);
      log("engine closed", event.code);
    };
    socket.onerror = () => log("engine socket error");
  }

  // ---- The shell -------------------------------------------------------------------------

  const shell = window.__PP_SHELL__;
  const calls = {
    info: () => shell.info(),
    pickFolder: () => shell.pickFolder(),
    notify: () => shell.notify("Turn finished", "The agent finished its turn in the fallback page."),
    notifyThread: () => shell.notify("Needs your answer", "Click to open the thread.", "thread-123"),
    openExternal: () => shell.openExternal("https://tauri.app/"),
    openBad: () => shell.openExternal("file:///C:/Windows/System32/calc.exe"),
    badge3: () => shell.setBadge(3),
    badge0: () => shell.setBadge(0),
    getOpenAtLogin: () => shell.getOpenAtLogin(),
    openAtLoginOn: () => shell.setOpenAtLogin(true),
    openAtLoginOff: () => shell.setOpenAtLogin(false),
    navigateAway: () => {
      window.location.href = "https://example.com/";
      return Promise.resolve("asked the window to go to https://example.com/");
    },
    quit: () => shell.quit(),
  };

  async function run(name) {
    if (!shell) {
      log(`${name}: window.__PP_SHELL__ is missing`);
      return;
    }
    try {
      const result = await calls[name]();
      log(`${name} ok`, result === undefined ? null : result);
    } catch (e) {
      log(`${name} error`, e && e.message ? e.message : String(e));
    }
  }

  window.addEventListener("pp-shell:open-thread", (event) => {
    log("pp-shell:open-thread", event.detail);
  });

  // For a driver attached to the web view (development only): run a button's call by name.
  window.__ppFallbackRun = run;

  document.addEventListener("DOMContentLoaded", () => {
    for (const button of document.querySelectorAll("button[data-call]")) {
      button.addEventListener("click", () => run(button.dataset.call));
    }
    log("page ready", { engine: Boolean(engine), shell: Boolean(shell), origin: window.location.origin });
    connect();
  });
})();
