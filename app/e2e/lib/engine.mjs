// The real engine with its scripted agent, on a temporary data folder, serving the built UI.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** The `pp-engine` program built by `cargo build -p pp-engine-bin` (PP_E2E_ENGINE overrides). */
export function enginePath(appDir) {
  const p = process.env.PP_E2E_ENGINE ?? join(appDir, "target", "debug", process.platform === "win32" ? "pp-engine.exe" : "pp-engine");
  if (!existsSync(p)) throw new Error(`No engine at ${p}. Build it first: cargo build -p pp-engine-bin (from app/).`);
  return p;
}

/**
 * Starts the engine. It prints one JSON line when ready and stops when its standard input
 * closes: `stop()` closes it, then kills it if it has not gone in 10 seconds.
 */
export async function startEngine({ appDir, dataDir, uiDir }) {
  const token = randomBytes(16).toString("hex");
  const proc = spawn(enginePath(appDir), ["--fake", "--data-dir", dataDir, "--port", "0", "--token", token, "--ui-dir", uiDir], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let log = "";
  proc.stderr.on("data", (d) => {
    log = (log + d).slice(-20_000);
  });
  const ready = await new Promise((ok, fail) => {
    let out = "";
    const timer = setTimeout(() => fail(new Error(`The engine was not ready in 30 seconds.\n${log}`)), 30_000);
    proc.stdout.on("data", (d) => {
      out += d;
      const line = out.split("\n")[0];
      if (out.includes("\n")) {
        clearTimeout(timer);
        try {
          ok(JSON.parse(line));
        } catch {
          fail(new Error(`The engine said something unexpected: ${line}`));
        }
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`The engine stopped (code ${code}).\n${log}`));
    });
  });
  const port = ready.port;
  const stop = async () => {
    if (proc.exitCode !== null) return;
    proc.stdin.end();
    for (let i = 0; i < 100 && proc.exitCode === null; i++) await sleep(100);
    if (proc.exitCode === null) proc.kill();
  };
  return { proc, port, token, wsUrl: `ws://127.0.0.1:${port}/ws?token=${token}`, stop, log: () => log };
}

/** A plain request to the engine, for test setup and checks (the UI is what is under test). */
export async function engineCall(wsUrl, method, params = {}) {
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = () => fail(new Error("Couldn't connect to the engine."));
  });
  try {
    return await new Promise((ok, fail) => {
      ws.onmessage = (m) => {
        const f = JSON.parse(m.data);
        if (f.id !== 1) return;
        if (f.error) fail(new Error(`${method}: ${f.error.code}: ${f.error.message}`));
        else ok(f.result);
      };
      ws.send(JSON.stringify({ id: 1, method, params }));
    });
  } finally {
    ws.close();
  }
}
