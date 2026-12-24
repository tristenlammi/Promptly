// The app updating itself, against a stand-in Promptly server and a stand-in installer: a small
// program that only writes down how it was started. Nothing is installed.
//
//   node update.mjs [path to a DEBUG build of promptly.exe]
//
// Windows only, and needs `rustc`. A debug build, because only that takes the test key of
// `lib/test-sign.mjs` in place of the owner's (`PP_UPDATE_KEY`). Build it with the UI built first:
//   npm --prefix ui run build && cargo build -p pp-shell

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { attach } from "./lib/cdp.mjs";
import { testKey, testSign } from "./lib/test-sign.mjs";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exe = resolve(process.argv[2] ?? join(appDir, "target", "debug", "promptly.exe"));
if (process.platform !== "win32") throw new Error("This check runs on Windows only.");
if (!existsSync(exe)) throw new Error(`There is no program at ${exe}.`);

let passed = 0;
async function step(name, fn) {
  const t = Date.now();
  process.stdout.write(`  ${name} … `);
  await fn();
  passed++;
  console.log(`ok (${Date.now() - t} ms)`);
}
const must = (ok, why) => {
  if (!ok) throw new Error(why);
};
async function until(what, fn, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error(`Not seen in ${ms / 1000} s: ${what}`);
}
const freePort = () =>
  new Promise((ok) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

const root = mkdtempSync(join(tmpdir(), "pp-update-e2e-"));
const dataDir = join(root, "data");
mkdirSync(join(dataDir, "shell"), { recursive: true });
writeFileSync(join(dataDir, "shell", "promptly.json"), JSON.stringify({ projects: true }));
const ran = join(root, "ran.txt");
const starts = () => (existsSync(ran) ? readFileSync(ran, "utf8").trim().split("\n") : []);

// The stand-in installer.
writeFileSync(
  join(root, "stub.rs"),
  `use std::io::Write; fn main() { let a: Vec<String> = std::env::args().skip(1).collect();
  let mut f = std::fs::OpenOptions::new().create(true).append(true).open(std::env::var("PP_STUB_OUT").unwrap()).unwrap();
  writeln!(f, "{}", a.join(" ")).unwrap(); }`,
);
execFileSync("rustc", ["-o", join(root, "stub.exe"), join(root, "stub.rs")], { stdio: "inherit" });
const stub = readFileSync(join(root, "stub.exe"));

/** What the server hands out; null: it does not know the app. */
let offer = null;
let downloads = 0;
const give = (version, { signedAs = version, signature = true } = {}) => (offer = { version, ...(signature ? { signature: testSign(stub, signedAs) } : {}) });
const port = await freePort();
const server = http.createServer((q, a) => {
  if (q.url === "/api/health") return a.end(JSON.stringify({ status: "ok", service: "promptly-backend" }));
  if (q.url.startsWith("/downloads/")) {
    if (!offer) return a.writeHead(404).end();
    if (q.url === "/downloads/PromptlyProjects.json") return a.end(JSON.stringify(offer));
    downloads++;
    return a.end(stub);
  }
  a.setHeader("content-type", "text/html");
  a.end("<!doctype html><title>Stand-in</title>");
});
await new Promise((ok) => server.listen(port, "127.0.0.1", ok));

const cdpPort = await freePort();
let proc;
let session;
let page;
let exitCode = null;
function launch() {
  exitCode = null;
  proc = spawn(exe, [], {
    stdio: "ignore",
    env: { ...process.env, PP_FAKE_PROVIDER: "1", PP_DATA_DIR: dataDir, PP_UPDATE_KEY: testKey, PP_STUB_OUT: ran, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort} --remote-allow-origins=http://127.0.0.1:${cdpPort}` },
  });
  proc.on("exit", (c) => (exitCode = c ?? -1));
}
async function start() {
  launch();
  await until("the app's page", async () => {
    must(exitCode === null, `The program ended by itself with code ${exitCode}.`);
    try {
      ({ session, page } = await attach(cdpPort));
      return true;
    } catch {
      return false;
    }
  }, 40_000);
  await page.waitFor("the app", () => !!document.querySelector('a[href*="settings"]'), [], 30_000);
}
const state = () => page.eval(() => window.__PP_SHELL__.update.state());
const stage = (want) => until(`updating being ${want}`, async () => (await state()).stage === want);
const look = () => page.eval(() => window.__PP_SHELL__.update.look().then(() => true));
const press = (name) =>
  until(`the button "${name}"`, () => page.eval((n) => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === n && !x.disabled); b?.click(); return !!b; }, name));
const ended = async () => {
  session?.close();
  session = null;
  await until("the app ending", () => exitCode !== null, 30_000);
};

try {
  await start();
  await step("without a server there is nowhere to look", () => stage("no_server"));
  await step("a server without the app, and one with an older version", async () => {
    await page.eval((a) => window.__PP_SHELL__.promptly.connect(a).then(() => true), `http://127.0.0.1:${port}`);
    await stage("absent");
    give("0.0.1");
    await look();
    await stage("current");
    must(downloads === 0, "it downloaded an older version");
  });
  await step("a version without a signature is only told of", async () => {
    give("9.9.0", { signature: false });
    await look();
    await stage("by_hand");
    must(downloads === 0, "it downloaded what it cannot check");
  });
  await step("an old release passed off as a new one is refused", async () => {
    give("9.9.0", { signedAs: "0.0.1" });
    await look();
    await stage("refused");
    must(!existsSync(join(dataDir, "shell", "update")), "it was kept");
  });
  await step("a signed one is downloaded, and goes in when the person says so", async () => {
    give("9.9.0");
    await look();
    await stage("ready");
    // The bar under the top row, over Promptly's page too.
    await page.text("Promptly 9.9.0 is ready.");
    await press("Restart now");
    await ended();
    must(exitCode === 0, `it ended with code ${exitCode}`);
    must((await until("the installer", () => starts().length && starts()))[0] === "/P /R /UPDATE", starts()[0]);
  });
  await step("one that did not install does not keep the app from opening", async () => {
    await start();
    await stage("ready");
    must(starts().length === 1, "it was started again by itself");
  });
  await step("the next one goes in by itself at the next start, before anything opens", async () => {
    give("9.9.1");
    await look();
    must((await state()).version === "9.9.1", JSON.stringify(await state()));
    await page.eval(() => (window.__PP_SHELL__.quit(), true)).catch(() => {});
    await ended();
    must(starts().length === 1, "it ran while quitting");
    launch();
    await until("the app making way", () => exitCode !== null, 15_000);
    must(exitCode === 0 && (await until("the installer", () => starts()[1])) === "/P /R /UPDATE", `${exitCode} ${starts()}`);
  });
  await step("turned off, it neither looks nor installs by itself", async () => {
    await start();
    await page.eval(() => window.__PP_SHELL__.update.setAuto(false).then(() => true));
    give("9.9.2");
    await look();
    must((await state()).version === "9.9.2", JSON.stringify(await state()));
    await page.eval(() => (window.__PP_SHELL__.quit(), true)).catch(() => {});
    await ended();
    await start();
    must(starts().length === 2, "it was installed by itself");
    await page.eval(() => (window.__PP_SHELL__.quit(), true)).catch(() => {});
    await ended();
  });
  console.log(`\n${passed} steps passed`);
} catch (e) {
  const logs = join(dataDir, "shell", "logs");
  if (existsSync(logs)) for (const n of readdirSync(logs)) console.error(`--- ${n}\n${readFileSync(join(logs, n), "utf8").slice(-3000)}`);
  console.error(`\n${e.stack}`);
  process.exitCode = 1;
} finally {
  session?.close();
  if (proc && exitCode === null) {
    try {
      execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // Already gone.
    }
  }
  server.close();
  server.closeAllConnections();
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(root, { recursive: true, force: true });
      break;
    } catch {
      await sleep(500);
    }
  }
}
