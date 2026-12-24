// The two sides of the desktop app: the switch at the top, a Promptly server (a small stand-in
// this script runs on this computer) shown over the app's page, what that server's page can and
// cannot reach, and what happens when the server goes away and comes back.
//
//   node sides.mjs [path to promptly(.exe)] [folder for pictures of the window]
//
// Windows only, like shell.mjs. The stand-in's page reports what it found back to the stand-in,
// so nothing has to be let into that web view.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { attach } from "./lib/cdp.mjs";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exe = resolve(process.argv[2] ?? join(appDir, "target", "release", "promptly.exe"));
const pictures = process.argv[3] ? resolve(process.argv[3]) : null;
if (process.platform !== "win32") throw new Error("This check drives WebView2 and runs on Windows only.");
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

/** The page of the stand-in server: tries what it may do and what it may not, and tells. */
const PAGE = `<!doctype html><title>Stand-in</title><style>body{font:16px sans-serif;margin:0;height:100vh;background:#fdf6ee;display:grid;place-items:center}</style>
<p>The stand-in Promptly server's page</p><script>
(async () => {
  const t = window.__TAURI_INTERNALS__;
  const call = (c, a) => (t ? t.invoke(c, a).then((v) => ({ ok: v ?? null }), (e) => ({ no: String(e) })) : { no: "nothing there" });
  const found = { engine: typeof window.__PP_ENGINE__, shell: typeof window.__PP_SHELL__, info: await call("desktop_info"), badge: await call("desktop_badge", { count: 3 }), refused: {} };
  for (const c of ["shell_info", "shell_quit", "shell_promptly_state", "shell_promptly_disconnect", "shell_promptly_lend", "shell_promptly_lend_end", "shell_browser_state", "shell_get_open_at_login", "shell_update_install", "shell_update_auto"]) found.refused[c] = await call(c);
  found.connect = await call("shell_promptly_connect", { address: "example.org" });
  // Its place for the vault: wild sizes, and far too often. The app must neither obey nor hang.
  found.vault = await Promise.all(Array.from({ length: 60 }, (_, i) => call("desktop_vault", { room: { left: 1e9, top: -5, bottom: i }, at: "#/../../x?code=1" })));
  found.gone = await call("desktop_vault", { room: null, at: null });
  await fetch("/found", { method: "POST", body: JSON.stringify(found) });
  if (location.pathname === "/") { location.href = "http://tauri.localhost/index.html"; }
})();
</script>`;

function standIn(port) {
  const seen = { found: [], pages: 0, asked: null, answer: "waiting" };
  const sockets = new Set();
  const server = http.createServer((q, a) => {
    if (q.url === "/api/health") return a.end(JSON.stringify({ status: "ok", service: "promptly-backend" }));
    if (q.url === "/api/auth/sso-status") return a.end(JSON.stringify({ enabled: false }));
    if (q.url === "/api/computer-models/link/start") return a.end(JSON.stringify({ code: "ABCD-EFGH", secret: "s".repeat(40), expires_at: 0 }));
    if (q.url === "/api/computer-models/link/collect") return a.end(JSON.stringify({ state: seen.answer }));
    if (q.url.startsWith("/account/")) seen.asked = q.url;
    if (q.url === "/found") {
      let body = "";
      q.on("data", (d) => (body += d)).on("end", () => (seen.found.push(JSON.parse(body)), a.end()));
      return;
    }
    if (q.headers.accept?.includes("text/html")) seen.pages++;
    a.setHeader("content-type", "text/html");
    a.setHeader("x-frame-options", "DENY");
    a.end(PAGE);
  });
  server.on("connection", (s) => (sockets.add(s), s.on("close", () => sockets.delete(s))));
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok({ seen, stop: () => new Promise((done) => (server.close(done), sockets.forEach((s) => s.destroy()))) })));
}

/** A picture of the whole window, both web views as they lie in it. */
function picture(pid, name) {
  if (!pictures) return;
  mkdirSync(pictures, { recursive: true });
  const script = `
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public class W { [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr d, uint f);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
public struct R { public int L, T, Rr, B; } }
'@
[void][W]::SetProcessDPIAware()
$h=(Get-Process -Id ${pid}).MainWindowHandle; $r=New-Object W+R; [void][W]::GetWindowRect($h,[ref]$r)
$b=New-Object System.Drawing.Bitmap(($r.Rr-$r.L),($r.B-$r.T)); $g=[System.Drawing.Graphics]::FromImage($b); $d=$g.GetHdc(); [void][W]::PrintWindow($h,$d,2); $g.ReleaseHdc($d)
$b.Save('${join(pictures, `${name}.png`).replace(/'/g, "''")}')`;
  execFileSync("powershell", ["-NoProfile", "-Command", script], { stdio: "pipe" });
}

const root = mkdtempSync(join(tmpdir(), "pp-sides-e2e-"));
const dataDir = join(root, "data");
mkdirSync(dataDir);
const [cdpPort, port, wrongPort] = [await freePort(), await freePort(), await freePort()];
const wrong = http.createServer((_q, a) => a.end("<h1>It works!</h1>")).listen(wrongPort, "127.0.0.1");
let server = await standIn(port);
let proc;
let session;
let page;
let exitCode = null;

async function start() {
  exitCode = null;
  proc = spawn(exe, [], {
    stdio: "ignore",
    env: { ...process.env, PP_FAKE_PROVIDER: "1", PP_DATA_DIR: dataDir, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort} --remote-allow-origins=http://127.0.0.1:${cdpPort}` },
  });
  proc.on("exit", (c) => (exitCode = c ?? -1));
  await until("the app's page", async () => {
    must(exitCode === null, `The program ended by itself with code ${exitCode}.`);
    try {
      ({ session, page } = await attach(cdpPort));
      return true;
    } catch {
      return false;
    }
  }, 40_000);
  await page.waitFor("the switch", () => document.querySelectorAll('[aria-label="Which side of the app"] [role=radio]').length >= 2, [], 30_000);
}
const state = () => page.eval(() => window.__PP_SHELL__.promptly.state());
const status = (want) => until(`Promptly being ${want}`, async () => (await state()).status === want);
const sides = () => page.eval(() => [...document.querySelectorAll('[aria-label="Which side of the app"] [role=radio]')].map((r) => r.textContent.trim()));
const flip = async (name) => {
  must((await sides()).some((s) => s.startsWith(name)), `there is no ${name} at the top: ${await sides()}`);
  await page.eval((n) => ([...document.querySelectorAll('[aria-label="Which side of the app"] [role=radio]')].find((r) => r.textContent.trim().startsWith(n)).click(), true), name);
};
const connect = (a) =>
  page.eval((address) => window.__PP_SHELL__.promptly.connect(address).then(() => "ok", String), a);

try {
  await start();
  await step("a new app opens on Promptly, with Projects off and no server", async () => {
    const s = await state();
    must(s.status === "none" && s.showing && s.server === null && s.projects_on === false, JSON.stringify(s));
    must(!(await sides()).includes("Projects"), `${await sides()}`);
    picture(proc.pid, "1-new");
  });
  await step("Projects is turned on in the settings, and comes to the top", async () => {
    await page.eval(() => (document.querySelector('[aria-label="The app\'s settings"]').click(), true));
    await page.waitFor("the switch for Projects", () => !!document.querySelector('[role=switch][aria-label="Projects"]'), [], 10_000);
    must((await state()).showing === false, "the settings are not showing");
    await page.eval(() => (document.querySelector('[role=switch][aria-label="Projects"]').click(), true));
    await until("Projects at the top", async () => (await sides()).includes("Projects"));
    must((await state()).projects_on === true, "it is not on");
    picture(proc.pid, "1-projects");
  });
  await step("the Promptly side asks for an address, and refuses what is not Promptly", async () => {
    await flip("Promptly");
    await page.text("Open your Promptly");
    picture(proc.pid, "2-connect");
    must((await connect("http://example.org")).includes("https"), "plain http was let through");
    must((await connect(`http://127.0.0.1:${wrongPort}`)).includes("isn't Promptly"), "another site was taken for Promptly");
    must((await state()).status === "none", "a refused address was kept");
  });
  await step("a Promptly server opens, below the strip", async () => {
    const said = await connect(`http://127.0.0.1:${port}/chat?x=1`);
    must(said === "ok", said);
    await status("ready");
    await until("the stand-in's page", () => server.seen.found.length);
    await sleep(600);
    picture(proc.pid, "3-promptly");
  });
  await step("its page may do the five harmless things, and nothing else", async () => {
    const f = server.seen.found[0];
    must(f.info.ok?.app === "promptly-desktop" && f.info.ok.bridge === 3 && f.info.ok.vault === true, `desktop_info: ${JSON.stringify(f.info)}`);
    must("ok" in f.badge, `desktop_badge: ${JSON.stringify(f.badge)}`);
    must(f.engine === "undefined" && f.shell === "undefined", `the page was given ${f.engine} / ${f.shell}`);
    for (const [c, r] of [...Object.entries(f.refused), ["shell_promptly_connect", f.connect]]) must("no" in r, `the page could call ${c}: ${JSON.stringify(r)}`);
    const often = f.vault.filter((r) => /too often/i.test(r.no ?? "")).length;
    must("ok" in f.vault[0] && often >= 20 && often < 60, `desktop_vault: ${often} of 60 refused, first ${JSON.stringify(f.vault[0])}`);
    must("ok" in f.gone, `the vault can always be put away: ${JSON.stringify(f.gone)}`);
    must((await state()).unread === 3, "the unread number did not arrive");
    // It tried to go to the app's own page, and was kept where it was.
    must((await state()).status === "ready", "it went somewhere");
  });
  await step("lending this computer's models waits for a yes on Promptly's own page", async () => {
    const lend = async () => (await state()).lend;
    must((await lend()).state === "off", "it lent without being asked");
    const said = await page.eval(() => window.__PP_SHELL__.promptly.lend().then(() => "ok", String));
    must(said === "ok", said);
    must((await lend()).state === "asking" && (await lend()).code === "ABCD-EFGH", JSON.stringify(await lend()));
    must(await until("Promptly's page for it", () => server.seen.asked) === "/account/devices?computer=ABCD-EFGH", server.seen.asked);
    server.seen.answer = "denied";
    await until("the no", async () => (await lend()).state === "off" && (await lend()).ended);
  });
  await step("Projects is as it was after switching back", async () => {
    await page.eval(() => ((window.__kept = true), true));
    await flip("Projects");
    await until("Projects showing", async () => !(await state()).showing);
    must(await page.eval(() => window.__kept && !document.querySelector("[inert]")), "the page was loaded again");
    await sleep(300);
    picture(proc.pid, "4-back");
    await flip("Promptly");
  });
  await step("a server that goes away is said to be, and comes back by itself", async () => {
    await server.stop();
    await page.eval(() => window.__PP_SHELL__.promptly.reload().then(() => true));
    await status("unreachable");
    await page.text("Can't reach your Promptly");
    picture(proc.pid, "5-unreachable");
    server = await standIn(port);
    await status("ready");
  });
  await step("closing the window keeps the app in the tray; a second launch brings it back", async () => {
    execFileSync("powershell", ["-NoProfile", "-Command", `[void](Get-Process -Id ${proc.pid}).CloseMainWindow()`]);
    await sleep(1500);
    must(exitCode === null, "the app ended");
    const title = () => execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${proc.pid}).MainWindowTitle`], { encoding: "utf8" }).trim();
    must(title() !== "Promptly", "the window is still there");
    execFileSync(exe, [], { env: { ...process.env, PP_DATA_DIR: dataDir }, timeout: 15_000 });
    await until("the window", () => title() === "Promptly");
  });
  const quit = async () => {
    await page.eval(() => (window.__PP_SHELL__.quit(), true)).catch(() => {});
    session.close();
    session = null;
    await until("the app ending", () => exitCode !== null, 30_000);
  };
  await step("the server, the side and Projects are remembered", async () => {
    await quit();
    await start();
    await status("ready");
    must((await state()).showing, "it opened on the other side");
    must((await state()).projects_on, "Projects was off again");
  });
  await step("disconnecting leaves nothing open", async () => {
    await page.eval(() => window.__PP_SHELL__.promptly.disconnect().then(() => true));
    const s = await state();
    must(s.status === "none" && s.server === null && s.unread === 0, JSON.stringify(s));
    const pages = server.seen.pages;
    await sleep(500);
    must(server.seen.pages === pages, "the page was still loading");
  });
  must(session.errors.length === 0, session.errors.join("\n"));
  await quit();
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
  wrong.close();
  await server.stop();
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(root, { recursive: true, force: true });
      break;
    } catch {
      await sleep(500);
    }
  }
}
