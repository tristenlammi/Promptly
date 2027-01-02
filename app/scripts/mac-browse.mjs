// Uses the browser side of a debug build of Promptly.app on a Mac and checks what comes of it:
// tabs, history, downloads, what sites ask, the vault, the ad blocker, private windows, profiles,
// the agent's tools. Through the app's own door for tests (`web/mac/drive.rs`) and with the real
// mouse and keys, for which it needs the right to control the computer. On your own Mac it would
// take over the keyboard.
//
//   node mac-browse.mjs <Promptly.app> <folder for pictures and the logs> [part…]
//
// Needs `127.0.0.1 one.test two.test` in /etc/hosts.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [exe, seen] = [join(resolve(process.argv[2]), "Contents/MacOS/promptly"), resolve(process.argv[3])];
const wanted = process.argv.slice(4);
mkdirSync(seen, { recursive: true });
const [HOME, SITES, DRIVE] = [8801, 8802, 8803];
const one = `http://one.test:${SITES}`;
const two = `http://two.test:${SITES}`;

// ---- what it visits -------------------------------------------------------------------------------

const html = (title, body) => `<!doctype html><meta charset=utf-8><title>${title}</title><link rel=icon href=/icon.png><body style="font:16px sans-serif;margin:20px">${body}`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAFklEQVR42mNk+M9QzwAEjDAGNzYAACAABQEB9rRxAAAAAElFTkSuQmCC", "base64");
const pages = {
  "/": () => html("Front", `<h1>Front page</h1><a id=next href=/next style="display:inline-block;padding:20px;background:#ddd">Next page</a> <a id=blank target=_blank href=/blank style="display:inline-block;padding:20px;background:#ddd">In a new one</a> <a id=file href=/file style="display:inline-block;padding:20px;background:#ddd">A file</a> <button id=pop style="padding:20px" onclick="window.w=open('/popup','x','width=300,height=200')">A window</button><p>The word apple is here, and apple again, and a third apple.</p><p style="margin-top:2000px">The end</p>`),
  "/next": () => html("Next", "<h1>The next page</h1>"),
  "/beats": () => html("Beats", "<h1>It goes on</h1><script>setInterval(() => fetch('/beat'), 200)</script>"),
  "/blank": () => html("Blank", "<h1>Opened by a link</h1>"),
  "/popup": () => html("Popup", "<h1>A window of its own</h1><script>if (opener) opener.postMessage('hello from the window', '*')</script>"),
  "/form": () => html("Form", `<form action=/done><input name=user id=user autocomplete=username placeholder=Name><input name=pass type=password id=pass autocomplete=current-password placeholder=Password><textarea id=words></textarea><button id=send>Send</button></form>`),
  "/ask": () => html("Ask", `<form action=/done><input name=user aria-label=Name placeholder=Name><button>Look up</button></form>`),
  "/done": () => html("Done", "<h1>It was sent</h1>"),
  "/ads": () => html("Ads", `<h1>A page with adverts</h1><div id=ad class="sidebar__ad" style="height:90px;background:red">ADVERT</div><script>const t=(n,u)=>{const i=document.createElement('script');i.onload=()=>window[n]='came';i.onerror=()=>window[n]='stopped';i.src=u+'?'+Math.random();document.head.append(i)};t('ad1','http://two.test:${SITES}/pogoadkit.js');t('ok1','http://two.test:${SITES}/plain.js');</script>`),
  "/keep": () => html("Keep", "<script>document.title='Keep '+(document.cookie.includes('k=1')?'had':'new')+' '+(localStorage.k||'none');document.cookie='k=1;max-age=99999';localStorage.k='1'</script>"),
  "/media": () => html("Media", `<button id=go style="padding:20px" onclick="play()">Play</button><script>navigator.mediaSession.metadata=new MediaMetadata({title:'A tone',artist:'The test'});navigator.mediaSession.setActionHandler('nexttrack',()=>window.nexted=true);function play(){const r=8000,n=r*40,b=new Uint8Array(44+n),v=new DataView(b.buffer);const s=(o,t)=>[...t].forEach((c,i)=>b[o+i]=c.charCodeAt(0));s(0,'RIFF');v.setUint32(4,36+n,true);s(8,'WAVEfmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,r,true);v.setUint32(28,r,true);v.setUint16(32,1,true);v.setUint16(34,8,true);s(36,'data');v.setUint32(40,n,true);for(let i=0;i<n;i++)b[44+i]=128+60*Math.sin(i/3);window.a=new Audio(URL.createObjectURL(new Blob([b],{type:'audio/wav'})));document.body.append(a);a.play().then(()=>window.plays='yes',e=>window.plays=String(e))}</script>`),
};
const posted = [];
let beats = 0;
function site(q, a) {
  if (q.url === "/beat") return beats++, a.writeHead(204).end();
  const path = q.url.split("?")[0];
  if (path === "/icon.png") return a.writeHead(200, { "content-type": "image/png" }).end(PNG);
  // The first is on the ad blocker's lists. For many others it has an empty stand-in, which a page
  // can't tell from the advert.
  if (path === "/pogoadkit.js" || path === "/plain.js") return a.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" }).end("1");
  if (path === "/file") return a.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="mac-browse.txt"' }).end("from the site");
  if (path === "/locked") {
    if (q.headers.authorization === `Basic ${Buffer.from("anna:open").toString("base64")}`) return a.writeHead(200, { "content-type": "text/html" }).end(html("Let in", "<h1>You are in</h1>"));
    return a.writeHead(401, { "www-authenticate": 'Basic realm="A locked room"', "content-type": "text/html" }).end(html("No", "No"));
  }
  const page = pages[path];
  a.writeHead(page ? 200 : 404, { "content-type": "text/html" }).end(page ? page() : html("Nothing", "404"));
}
/** The real Promptly (`mac-promptly.sh`): its pages from the folder they were built into, and its
 *  backend behind them, as nginx has it. */
const built = process.env.PROMPTLY_PAGES && resolve(process.env.PROMPTLY_PAGES);
const KINDS = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json", svg: "image/svg+xml", png: "image/png", wasm: "application/wasm", woff2: "font/woff2", webmanifest: "application/manifest+json" };
function real(q, a) {
  const path = new URL(q.url, "http://x").pathname;
  if (path.startsWith("/api/")) {
    const on = http.request({ host: "127.0.0.1", port: 8000, path: q.url, method: q.method, headers: { ...q.headers, "x-real-ip": "127.0.0.1" } }, (r) => (a.writeHead(r.statusCode, r.headers), r.pipe(a)));
    on.on("error", () => a.writeHead(502).end());
    return q.pipe(on);
  }
  const file = join(built, path);
  const there = file.startsWith(built) && existsSync(file) && statSync(file).isFile();
  const page = there ? file : join(built, /^\/passwords(\/|$)/.test(path) ? "passwords.html" : "index.html");
  a.writeHead(200, { "content-type": KINDS[page.split(".").pop()] ?? "application/octet-stream" }).end(readFileSync(page));
}
const home = http.createServer((q, a) => {
  if (built) return real(q, a);
  if (q.url === "/api/health") return a.writeHead(200, { "content-type": "application/json" }).end('{"status":"ok","service":"promptly-backend"}');
  if (q.url.startsWith("/api/")) return a.writeHead(404, { "content-type": "application/json" }).end("{}");
  a.writeHead(200, { "content-type": "text/html" }).end(html("Stand-in", `<h1>A stand-in for Promptly</h1><script>window.__promptlyDesktopKeep = async (kind, b) => (kind === "translate-page" ? { ok: true, data: { from: "English", blocks: b.blocks.map((l) => l.map((t) => t.toUpperCase())) } } : { ok: false, error: "Not here." })</script>`));
});
home.on("upgrade", (q, from) => {
  if (!built) return from.destroy();
  const to = net.connect(8000, "127.0.0.1", () => {
    to.write(`${q.method} ${q.url} HTTP/1.1\r\n${Object.entries(q.headers).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
    from.pipe(to).pipe(from);
  });
  for (const s of [from, to]) s.on("error", () => (from.destroy(), to.destroy()));
});
await new Promise((ok) => home.listen(HOME, "127.0.0.1", ok));
const sites = http.createServer(site);
await new Promise((ok) => sites.listen(SITES, "127.0.0.1", ok));

// ---- the app -----------------------------------------------------------------------------------------

let app, door, answers, ended, data;
const log = () => (existsSync(seen) ? execFileSync("sh", ["-c", `cat ${JSON.stringify(seen)}/log-*/*.log 2>/dev/null || true`], { encoding: "utf8", maxBuffer: 1e9 }) : "");
async function until(what, f, seconds = 10) {
  const end = Date.now() + seconds * 1000;
  let last;
  do {
    try {
      last = await f();
      if (last) return last;
    } catch (e) {
      last = e.message;
    }
    await sleep(150);
  } while (Date.now() < end);
  throw new Error(`no ${what} after ${seconds} s (last: ${JSON.stringify(last)?.slice(0, 600)})`);
}
let asking = Promise.resolve();
/** One question to the app at a time. */
function ask(what) {
  const mine = asking.then(async () => {
    door.write(`${JSON.stringify(what)}\n`);
    const r = await Promise.race([answers.next(), sleep(45_000).then(() => ({ done: true }))]);
    if (r.done) throw new Error(`the app did not answer ${JSON.stringify(what).slice(0, 200)}`);
    return JSON.parse(r.value);
  });
  asking = mine.catch(() => {});
  return mine;
}
async function js(on, text, more = {}) {
  const r = await ask({ do: "eval", on, js: text, ...more });
  if (r.error) throw new Error(`${on}: ${r.error}`);
  return r.r;
}
const web = (op, args = {}, on = "main") => js(on, `window.__TAURI_INTERNALS__.invoke("shell_web", ${JSON.stringify({ op, args })}).then((r) => r, (e) => { throw new Error("${op}: " + (e?.message ?? e)) })`);
const state = (on) => web("state", {}, on);
const view = (id) => `web-tab-${id}`;
const active = async () => (await state()).active;
const tab = async (id) => (await state()).tabs.find((t) => t.id === (id ?? null)) ?? null;
const heard = (kind) => js("main", `(window.__heard ?? []).filter(([k]) => k === ${JSON.stringify(`pp-shell:${kind}`)}).map(([, d]) => d)`);
const forget = () => js("main", "window.__heard = []");
const views = () => ask({ do: "views" });

async function start(more = {}) {
  data ??= mkdtempSync(join(tmpdir(), "mac-browse-"));
  mkdirSync(join(data, "shell"), { recursive: true });
  const settings = join(data, "shell", "promptly.json");
  if (!existsSync(settings)) writeFileSync(settings, JSON.stringify({ server: `http://localhost:${HOME}`, showing: true, projects: true }));
  const logs = join(seen, `log-${Date.now()}`);
  mkdirSync(logs, { recursive: true });
  ended = null;
  app = spawn(exe, [], { stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, PP_DATA_DIR: data, PP_LOG_DIR: logs, PP_FAKE_PROVIDER: "1", PP_DRIVE: String(DRIVE), ...more } });
  app.on("exit", (c, s) => (ended = s ?? c));
  await until("way in to the app", () => new Promise((ok, no) => {
    if (ended !== null) return no(new Error(`it ended with ${ended}`));
    const c = net.connect(DRIVE, "127.0.0.1", () => ok((door = c)));
    c.on("error", no);
  }), 60);
  door.on("error", () => {});
  answers = createInterface({ input: door })[Symbol.asyncIterator]();
  await until("page of the app", () => js("main", `[...document.querySelectorAll('[aria-label="Which side of the app"] [role=radio]')].some((r) => r.textContent.trim().startsWith("Browser"))`), 60);
  await js("main", `(window.__heard = [], ((d) => { window.dispatchEvent = (e) => { if (e.type.startsWith("pp-shell:")) window.__heard.push([e.type, e.detail]); return d.call(window, e); }; })(window.dispatchEvent), true)`);
  await js("main", `([...document.querySelectorAll('[aria-label="Which side of the app"] [role=radio]')].find((r) => r.textContent.trim().startsWith("Browser")).click(), true)`);
  await until("browser side", async () => (await state()).showing);
}
/** Another browser's things, as Chrome keeps them. */
function chrome() {
  const root = mkdtempSync(join(tmpdir(), "mac-import-"));
  const at = join(root, "Local", "Google", "Chrome", "Default");
  mkdirSync(at, { recursive: true });
  const link = (name, url) => ({ type: "url", name, url, date_added: "13380000000000000" });
  const folder = (name, children) => ({ type: "folder", name, children });
  writeFileSync(join(at, "Bookmarks"), JSON.stringify({ version: 1, roots: { bookmark_bar: folder("Bookmarks bar", [link("Bread", "https://bread.test/"), link("Butter", "https://butter.test/")]), other: folder("Other bookmarks", []), synced: folder("Mobile bookmarks", []) } }));
  const when = (ago) => (Date.now() - ago) * 1000 + 11644473600000000;
  execFileSync("sqlite3", [join(at, "History"), `CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, typed_count INTEGER, last_visit_time INTEGER, hidden INTEGER);
    CREATE TABLE visits(id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER, from_visit INTEGER, transition INTEGER);
    INSERT INTO urls VALUES(1, 'https://bread.test/sourdough', 'Sourdough', 2, 0, ${when(3600e3)}, 0);
    INSERT INTO visits VALUES(1, 1, ${when(7200e3)}, 0, 805306368), (2, 1, ${when(3600e3)}, 0, 805306368);`]);
  return root;
}
async function quit() {
  const gone = until("end of the app", () => ended !== null, 20);
  await ask({ do: "eval", on: "main", js: `(setTimeout(() => window.__PP_SHELL__.quit(), 50), true)` }).catch(() => {});
  await gone.catch(() => app.kill("SIGKILL"));
  door.destroy();
}

// ---- the person --------------------------------------------------------------------------------------

const osa = (...lines) => execFileSync("osascript", lines.flatMap((l) => ["-e", l]), { encoding: "utf8", timeout: 20_000 }).trim();
const inApp = (text) => osa(`tell application "System Events" to tell (first process whose unix id is ${app.pid})\n${text}\nend tell`);
const press = (key, held = "command down") => inApp(`set frontmost to true\nkeystroke "${key}"${held ? ` using {${held}}` : ""}`);
const code = (n, held) => inApp(`set frontmost to true\nkey code ${n}${held ? ` using {${held}}` : ""}`);
const type = (text) => inApp(`keystroke "${text}"`);
const pic = (name) => {
  try {
    execFileSync("screencapture", ["-x", join(seen, `${name}.png`)], { timeout: 10_000 });
  } catch {}
};
const mouse = (...args) => execFileSync("osascript", ["-l", "JavaScript", join(here, "mac-mouse.js"), ...args.map(String)], { timeout: 20_000, encoding: "utf8" }).trim();
/** Whether a view can be seen, and not only works: another may lie over it. It is painted green for
 *  a moment, and looked for on the screen. */
async function inSight(on) {
  await js(on, `(() => { const d = document.createElement("div"); d.id = "in-sight"; d.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:rgb(0,255,0)"; document.documentElement.append(d); return 1 })()`);
  await sleep(500);
  pic("in-sight");
  const v = (await views()).find((v) => v.name === on);
  const [wide, high] = JSON.parse(mouse("screen"));
  const at = [0.15, 0.5, 0.85].map((part) => {
    const [x, y] = [0, 1].map((i) => (v.corner[i] + v.at[i] + v.size[i] * (i ? 0.5 : part)) / v.scale);
    return JSON.parse(mouse("colour", join(seen, "in-sight.png"), x / wide, y / high));
  });
  await js(on, `document.getElementById("in-sight")?.remove() ?? 1`);
  must(at.every(([r, g, b]) => g > 180 && r < 150 && b < 150), `${on} can't be seen: ${JSON.stringify(at)}`);
}
/** Presses the middle of what a selector finds in a view, with the real mouse. */
async function click(on, selector, how = "click") {
  const at = await js(on, `(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r && [r.x + r.width / 2, r.y + r.height / 2] })()`);
  if (!at) throw new Error(`there is no ${selector}`);
  const v = (await views()).find((v) => v.name === on);
  const [x, y] = [0, 1].map((i) => (v.corner[i] + v.at[i]) / v.scale + at[i]);
  // The Passwords panel takes no press of a mouse that was not moved there: a page may have opened it
  // right under the mouse.
  mouse("move", x - 6, y - 3);
  mouse("move", x - 3, y - 1);
  mouse(how, x, y);
}
const go = async (url) => {
  const id = (await active()) ?? (await web("new"), await active());
  await web("go", { id, text: url });
  return until(`page ${url}`, async () => {
    const t = await tab(id);
    return t && !t.loading && t.url.startsWith(url) && !["", "New tab"].includes(t.title) && (await js(view(id), "document.readyState === 'complete' && location.href").catch(() => ""))?.startsWith?.(url) && t;
  }, 20);
};

// ---- what is checked ------------------------------------------------------------------------------------

const results = [];
async function check(name, f) {
  const t = Date.now();
  try {
    // What the system asks by itself (devices on the home network) would lie over everything.
    const over = execFileSync("osascript", ["-l", "JavaScript", join(here, "mac-mouse.js"), "allow"], { encoding: "utf8", timeout: 20_000 }).trim();
    if (over) console.log(`  the system asked: ${over}`);
    // What the check before this one left open.
    if ((await state()).panel) await web("panel", { text: null });
  } catch {}
  try {
    const said = await f();
    results.push([true, name]);
    console.log(`ok      ${name} (${Date.now() - t} ms)${said !== undefined ? `: ${typeof said === "string" ? said : JSON.stringify(said)}` : ""}`.slice(0, 900));
  } catch (e) {
    results.push([false, name]);
    console.log(`FAILED  ${name}: ${e.message}`.slice(0, 1500));
    pic(`failed-${results.length}`);
    console.log("  in front:", JSON.stringify(await ask({ do: "window" }).catch((e) => e.message)));
  }
}
const must = (yes, why) => {
  if (!yes) throw new Error(typeof why === "string" ? why : JSON.stringify(why));
};

const parts = {
  async tabs() {
    await check("a page opens in a tab", async () => {
      const t = await go(`${one}/`);
      must(t.title === "Front", t);
      pic("tabs");
      return t;
    });
    await check("its page lies where the app's page left room", async () => {
      const v = (await views()).find((v) => v.name.startsWith("web-tab-"));
      must(v.size[0] > 300 && v.size[1] > 300, v);
      return v;
    });
    await check("its icon is there", () => until("icon", async () => Object.keys((await web("icons")) ?? {}).length > 0));
    await check("the mouse over a link is seen by the page", async () => {
      const on = view(await active());
      await js(on, "(document.querySelector('#next').addEventListener('mousemove', () => (window.over = true)), true)");
      await click(on, "#next", "move");
      await until("it", () => js(on, "window.over && document.querySelector('#next').matches(':hover')"));
      await sleep(300);
      try {
        execFileSync("screencapture", ["-x", "-C", join(seen, "hover.png")]);
      } catch {}
    });
    await check("a link is followed with the mouse", async () => {
      await click(view(await active()), "#next");
      await until("next page", async () => (await tab(await active())).title === "Next");
    });
    await check("back and forward", async () => {
      const id = await active();
      must((await tab(id)).back, "it cannot go back");
      await web("back");
      await until("the page before", async () => (await tab(id)).title === "Front");
      must((await tab(id)).forward, "it cannot go forward");
      await web("forward");
      await until("the page after", async () => (await tab(id)).title === "Next");
      await web("back");
      await until("the page before", async () => (await tab(id)).title === "Front");
    });
    await check("a link for a new tab opens one in front", async () => {
      const had = await active();
      await click(view(had), "#blank");
      await until("new tab", async () => (await active()) !== had && (await tab(await active())).title === "Blank");
      await web("close");
      await until("old tab", async () => (await active()) === had);
    });
    await check("a tab that is closed ends", async () => {
      const had = await active();
      await web("new", { text: `${one}/beats` });
      await until("its page", async () => beats > 2);
      await web("close");
      await until("old tab", async () => (await active()) === had);
      await sleep(2500);
      const then = beats;
      await sleep(2000);
      must(beats === then, `the page goes on: ${then}, then ${beats}`);
    });
    await check("⌘ and a click opens it behind", async () => {
      const had = await active();
      const n = (await state()).tabs.length;
      await click(view(had), "#next", "cmd-click");
      await until("tab behind", async () => (await state()).tabs.length === n + 1);
      must((await active()) === had, "it came to the front");
      const other = (await state()).tabs.find((t) => t.id !== had && t.url.endsWith("/next"));
      must(other, (await state()).tabs);
      await web("close", { id: other.id });
    });
    await check("a page's window opens after a click, and can speak to the page", async () => {
      const had = await active();
      await js(view(had), "(window.addEventListener('message', (e) => (window.said = e.data)), true)");
      await click(view(had), "#pop");
      await until("its word", () => js(view(had), "window.said"));
      // It asked for a size, so it is a window and no tab.
      const own = (v) => v.name.startsWith("web-popup-");
      const v = (await views()).find(own);
      must(v && v.window !== "main" && v.url.endsWith("/popup"), (await views()).map((v) => [v.name, v.url]));
      pic("popup");
      await js(v.name, "(setTimeout(() => close(), 50), true)");
      await until("its end", async () => !(await views()).some(own));
      must((await active()) === had, "another tab is in front");
    });
    await check("a window nobody asked for does not open", async () => {
      const n = (await state()).tabs.length;
      await js(view(await active()), "(setTimeout(() => open('/popup'), 1600), true)");
      await sleep(3000);
      must((await state()).tabs.length === n, "it opened");
      return (await state()).shield?.windows;
    });
    await check("the app's own buttons around the page take the mouse", async () => {
      const n = (await state()).tabs.length;
      await js("main", `([...document.querySelectorAll("button")].find((b) => /^New tab/.test(b.getAttribute("aria-label") ?? b.innerText.trim())).id = "test-new", true)`);
      await click("main", "#test-new");
      await until("new tab", async () => (await state()).tabs.length === n + 1);
      await web("close");
    });
    await check("⌘T, typing an address and ⌘W", async () => {
      const [had, n] = [await active(), (await state()).tabs.length];
      press("t");
      await until("new tab", async () => (await state()).tabs.length === n + 1);
      await sleep(600);
      type(`one.test:${SITES}/next`);
      await sleep(300);
      code(36);
      await until("the page", async () => (await tab(await active())).title === "Next");
      pic("typed");
      press("w");
      await until("the tab before", async () => (await active()) === had);
    });
    await check("⌘ and a number, and ⌘⇧T", async () => {
      await web("new", { text: `${one}/next`, back: false });
      await until("the page", async () => (await tab(await active())).title === "Next");
      const ids = (await state()).tabs.map((t) => t.id);
      press("1");
      await until("first tab", async () => (await active()) === ids[0]);
      press("9");
      await until("last tab", async () => (await active()) === ids.at(-1));
      press("w");
      await until("fewer", async () => (await state()).tabs.length === ids.length - 1);
      press("t", "command down, shift down");
      await until("it again", async () => (await tab(await active()))?.title === "Next");
      await web("close");
    });
    await check("two pages side by side", async () => {
      await web("select", { id: (await state()).tabs[0].id });
      await web("beside", { text: `${two}/next` });
      await until("both", async () => (await state()).splits[0]?.tabs.length === 2);
      await sleep(1000);
      const both = (await state()).splits[0].tabs;
      const all = (await views()).filter((v) => both.includes(Number(v.name.slice(8))));
      must(all.length === 2 && Math.abs(all[0].at[0] - all[1].at[0]) > 200, all);
      pic("split");
      await web("close", { id: both[1], on: true });
    });
    await check("a tab sleeps and wakes", async () => {
      const id = (await state()).tabs[0].id;
      await web("new", { text: `${one}/next` });
      await web("sleep", { id });
      await until("sleep", async () => (await tab(id)).asleep);
      await web("select", { id });
      await until("its page", async () => (await js(view(id), "document.title")) === "Front");
      await web("close-others", { id });
    });
    await check("a quick look at a link, over the page", async () => {
      await web("peek", { text: `${two}/next` });
      await until("it", async () => (await state()).peek?.title === "Next");
      await sleep(900);
      pic("peek");
      await inSight(view((await state()).peek.id));
      await web("peek-end");
      await until("its end", async () => !(await state()).peek);
    });
  },

  async pages() {
    // The first time it loads the pages again that were there before it.
    await until("the ad blocker", async () => (await web("shield", { call: { do: "settings" } })).stage === "ready", 90);
    await go(`${one}/`);
    const id = await active();
    await check("words are found, counted and left again", async () => {
      await forget();
      await web("find", { text: "apple" });
      const r = await until("count", async () => {
        const r = (await heard("web-find")).at(-1);
        return r?.of === 3 && r;
      });
      await web("find", { on: true });
      await sleep(400);
      pic("find");
      await web("find");
      return r;
    });
    await check("⌘F opens the box for it", async () => {
      await click(view(id), "h1");
      press("f");
      await until("box", () => js("main", "!!document.querySelector('input[aria-label*=ind i]')"));
      code(53);
    });
    await check("larger and smaller", async () => {
      await web("zoom", { on: true });
      const r = await until("larger", async () => {
        const z = (await ask({ do: "engine", on: view(id) })).r.zoom;
        return z > 1.05 && z;
      });
      await web("zoom");
      await until("as it was", async () => Math.abs((await ask({ do: "engine", on: view(id) })).r.zoom - 1) < 0.01);
      return r;
    });
    await check("a file comes down", async () => {
      rmSync(join(homedir(), "Downloads/mac-browse.txt"), { force: true });
      await click(view(id), "#file");
      const d = await until("file", async () => (await state()).downloads.find((d) => d.done));
      must(readFileSync(join(homedir(), "Downloads/mac-browse.txt"), "utf8") === "from the site", "it is not what was sent");
      return d;
    });
    await check("the right button opens the app's menu", async () => {
      await forget();
      await click(view(id), "#next", "right");
      const m = await until("menu", async () => (await heard("web-menu")).at(-1));
      must(m.link?.endsWith("/next"), m);
      await sleep(600);
      pic("menu");
      code(53);
      return m.items.map((i) => i.name);
    });
    await check("a page's question is asked and answered", async () => {
      await js(view(id), "(setTimeout(() => (window.sure = confirm('Are you sure?')), 50), true)");
      await sleep(1500);
      pic("confirm");
      code(36);
      must((await until("answer", async () => String(await js(view(id), "window.sure")) !== "undefined" && "yes")) === "yes");
      must((await js(view(id), "window.sure")) === true, "the answer was no");
    });
    await check("a page's message can be printed", async () => {
      await web("print", { id });
      await sleep(2500);
      pic("print");
      code(53);
      await sleep(800);
    });
    await check("a name and a password for a site", async () => {
      const t = web("new", { text: `${one}/locked` });
      await sleep(2000);
      pic("locked");
      type("anna");
      code(48);
      type("open");
      await sleep(500);
      code(36);
      await t;
      await until("the room", async () => (await tab(await active())).title === "Let in");
      await web("close");
    });
    await check("a site asks for the microphone, and the no is kept", async () => {
      await go(`http://localhost:${SITES}/`);
      await js(view(await active()), "(navigator.mediaDevices.getUserMedia({ audio: true }).then(() => (window.mic = 'yes'), (e) => (window.mic = e.name)), true)");
      await sleep(1500);
      pic("microphone");
      code(53);
      const said = await until("answer", () => js(view(id), "window.mic"));
      return [said, (await web("sites")).sites];
    });
    await check("a site that is not there", async () => {
      await web("go", { id, text: "http://one.test:8899/" });
      const t = await until("trouble", async () => (await tab(id)).trouble);
      await sleep(500);
      pic("trouble");
      await web("go", { id, text: "http://one.test:9/" });
      await until("the same for a port no browser goes to", async () => (await tab(id)).trouble?.url.includes(":9/"));
      const shown = await js("main", "document.querySelector('.addr .u').textContent");
      must(shown.includes("one.test"), `the address bar has: ${shown}`);
      return t;
    });
    await check("a certificate that does not hold", async () => {
      await web("go", { id, text: "https://self-signed.badssl.com/" });
      const t = await until("trouble", async () => (await tab(id)).trouble?.kind === "unsafe" && (await tab(id)).trouble, 20);
      await web("trust", { id, on: true });
      await until("the page", async () => (await tab(id)).title.includes("badssl"), 20);
      await web("trust", { id, on: false });
      return t;
    });
    await check("what was visited is in the history", async () => {
      const h = await web("history", { call: { do: "list", text: "" } });
      must(JSON.stringify(h).includes("/next") || JSON.stringify(h).includes(`${one}/`), h);
      const s = await web("history", { call: { do: "suggest", text: "fro" } });
      return s;
    });
    await check("sound is seen, shown and can be stopped from outside", async () => {
      await go(`${one}/media`);
      await click(view(id), "#go");
      await until("sound", () => js(view(id), "window.plays === 'yes'"));
      await until("it in the tab", async () => (await tab(id)).sound);
      await web("new", { text: `${one}/next` });
      const p = await until("it in the strip", async () => (await state()).playing, 12);
      must(p.title === "A tone" && p.next, p);
      await web("playing", { text: "next" });
      await until("next", () => js(view(id), "window.nexted"));
      await web("playing", { text: "turn" });
      await until("silence", () => js(view(id), "window.a.paused"));
      await web("close");
      return p;
    });
    await check("a picture of a page", async () => must((await web("picture"))?.length > 5000, "there is none"));
    await check("the whole screen, and back", async () => {
      await web("select", { id });
      await go(`${one}/`);
      await js(view(id), "(document.addEventListener('click', () => document.documentElement.requestFullscreen(), { once: true }), true)");
      await click(view(id), "h1");
      await until("whole screen", async () => (await state()).full);
      await sleep(1500);
      pic("full");
      code(53);
      await until("as it was", async () => !(await state()).full);
      await sleep(1500);
      pic("after-full");
    });
    await check("a real site", async () => {
      const t = await go("https://example.com/");
      must(t.title === "Example Domain", t);
    });
    await check("tabs, cookies and the history are there after a restart", async () => {
      await web("select", { id });
      await go(`${one}/keep`);
      must((await tab(id)).title === "Keep new none", await tab(id));
      await sleep(1500);
      await quit();
      await start();
      const t = await until("the tab", async () => {
        const t = await tab(await active());
        return t?.title?.startsWith("Keep") && !t.loading && t;
      });
      await web("reload");
      await until("what it kept", async () => (await tab(t.id)).title === "Keep had 1");
      const h = JSON.stringify(await web("history", { call: { do: "list", text: "" } }));
      must(h.includes("/keep"), `the history is gone: ${h}`);
    });
  },

  async vault() {
    const back = async (text) => {
      const r = await ask({ do: "background", on: "passwords", js: text });
      if (r.error || r.asleep) throw new Error(JSON.stringify(r));
      return r.r;
    };
    await go(`${one}/form`);
    await check("the extension is there", () => until("it", async () => (await state()).extension, 30));
    await check("its page in the background works", async () => {
      const r = await until("its name", () => back("(globalThis.browser ?? chrome).runtime.getManifest().name"), 20);
      return r;
    });
    await check("the app speaks with it", async () => {
      const w = await web("vault-lock");
      return w;
    });
    await check("bookmarks: one on the bar, and off again", async () => {
      must((await web("bookmark")) === true, "it was not put there");
      const bar = JSON.stringify(await web("bookmarks"));
      must(bar.includes("/form"), bar);
      must((await web("bookmark")) === false, "it was not taken off");
    });
    await check("the extension has the same bookmarks", async () => {
      await web("bookmark");
      const asks = (what, ...args) => back(`(globalThis.browser ?? chrome).runtime.sendNativeMessage("org.promptly.app", ${JSON.stringify(JSON.stringify({ do: what, args }))}).then(String)`);
      const r = await asks("bookmarks.getTree");
      must(r.includes("/form"), r);
      const h = await until("history", async () => {
        const h = await asks("history.search", { text: "", startTime: 0 });
        if (!h.includes("/form")) throw new Error(h);
        return h;
      });
      await web("bookmark");
      return h.slice(0, 300);
    });
    await check("Passwords opens over the page", async () => {
      await web("panel", { text: "site" });
      const v = await until("its view", async () => (await views()).find((v) => v.name.startsWith("web-panel")));
      const said = await until("its words", async () => (await js(v.name, "document.body.innerText")).trim(), 20);
      await sleep(800);
      pic("vault-panel");
      await web("panel", { text: "site" });
      return [v.url, said.slice(0, 300)];
    });
    await check("the whole vault opens", async () => {
      await web("panel", { text: "vault" });
      const v = await until("its view", async () => (await views()).find((v) => v.name.startsWith("web-panel") && v.url.includes("vault.html")));
      const said = await until("its words", async () => (await js(v.name, "document.body.innerText")).trim(), 20);
      await sleep(800);
      pic("vault");
      await web("panel", { text: "vault" });
      return said.slice(0, 300);
    });
    await check("it sees the sign-in boxes of a page", async () => {
      const id = await active();
      await js(view(id), "(document.querySelector('#user').focus(), true)");
      await sleep(800);
      pic("form");
      return js(view(id), "[...document.documentElement.children].map((e) => e.localName)");
    });
    await check("a page is given passkeys", async () => {
      await go(`http://localhost:${SITES}/form`);
      const id = await active();
      const r = await js(view(id), "({ secure: isSecureContext, has: typeof PublicKeyCredential, ours: !String(navigator.credentials?.get).includes('native code') })");
      must(r.has === "function" && r.ours, r);
      return r;
    });
  },

  /** The vault of a real person, on the real server. */
  async filling() {
    const MASTER = "correct horse battery staple 7!";
    const person = JSON.parse(readFileSync(process.env.PROMPTLY_PERSON, "utf8"));
    const text = (on) => js(on, "document.body.innerText");
    const tap = (on, what) => until(`button ${what}`, () => js(on, `(() => { const b = [...document.querySelectorAll("button, [role=button], label, a")].find((b) => !b.disabled && ((b.getAttribute("aria-label") ?? "") === ${JSON.stringify(what)} || b.innerText.trim().startsWith(${JSON.stringify(what)}))); b?.click(); return !!b })()`), 15);
    const fill = (on, label, value) => until(`box ${label}`, () => js(on, `(() => { const named = (i) => (i.getAttribute("aria-label") ?? "") + " " + [...(i.labels ?? [])].map((l) => l.innerText).join(" ") + " " + i.placeholder; const i = [...document.querySelectorAll("input")].find((i) => named(i).includes(${JSON.stringify(label)})); if (!i) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event("input", { bubbles: true })); return true })()`), 15);
    const panel = () => until("Passwords", async () => (await views()).find((v) => v.name.startsWith("web-panel"))?.name);
    const told = async (m) => {
      const r = await js(await panel(), `(globalThis.browser ?? chrome).runtime.sendMessage(${JSON.stringify(m)})`);
      if (!r?.ok) throw new Error(`${m.t}: ${JSON.stringify(r)}`);
      return r.r;
    };
    await check("the person signs in to Promptly", async () => {
      const v = await until("Promptly's page", async () => (await views()).find((v) => v.name === "promptly" && v.url.startsWith(`http://localhost:${HOME}`)), 30);
      const r = await js(v.name, `fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(${JSON.stringify(person)}) }).then((r) => r.status)`);
      must(r === 200, `sign in: ${r}`);
      await js(v.name, "(setTimeout(() => location.reload(), 50), true)");
      await sleep(4000);
      return v.name;
    });
    await check("a vault is made, in the app", async () => {
      await web("panel", { text: "vault" });
      const on = await panel();
      const first = await until("its first words", async () => /I understand|Connect|vault password/i.test(await text(on)) && text(on), 30);
      pic("vault-first");
      console.log("  says:", JSON.stringify(first.slice(0, 400)));
      await tap(on, "I understand");
      await tap(on, "Continue");
      await fill(on, "New vault password", MASTER);
      await fill(on, "Type it again", MASTER);
      await until("its strength", async () => (await text(on)).includes("Strong"));
      await sleep(500);
      await tap(on, "Make my vault");
      const key = await until("the key", () => js(on, `document.querySelector('[data-testid="secret-key"]')?.textContent.trim()`), 40);
      await tap(on, "Save my recovery sheet");
      await tap(on, "It's somewhere safe");
      await fill(on, "Last group", key.slice(key.lastIndexOf("-") + 1));
      await tap(on, "Done");
      await tap(on, "Open my vault");
      await until("open vault", async () => (await state()).unlocked, 30);
      await sleep(1000);
      pic("vault-open");
    });
    const page = `http://localhost:${SITES}/form`;
    await check("a login is kept, and counted on its page", async () => {
      await web("panel", { text: "vault" });
      await panel();
      await sleep(1500);
      await told({ t: "addLogin", title: "The form", url: page, username: "anna", password: "open-Sesame-9" });
      await web("panel", { text: null });
      await go(page);
      await until("number", async () => (await state()).badge, 20);
      return (await state()).badge;
    });
    await check("it is filled from the panel", async () => {
      await web("panel", { text: "site" });
      const on = await panel();
      // The open vault, which the panel showed before, has the login too.
      await until("the login", () => js(on, `!!document.querySelector('button[aria-label^="Fill"]')`), 20);
      await sleep(700);
      pic("panel-login");
      await inSight(on);
      await click(on, 'button[aria-label^="Fill"]');
      const id = await active();
      await until("the password", () => js(view(id), "document.querySelector('#pass').value === 'open-Sesame-9' && document.querySelector('#user').value === 'anna'"));
      await until("the panel gone by itself", async () => (await state()).panel === null);
    });
    await check("and from the menu at the box, by way of the panel", async () => {
      await go(`${page}?again`);
      const id = await active();
      await click(view(id), "#user");
      await sleep(700);
      code(125);
      await sleep(1500);
      pic("menu-login");
      const at = await js(view(id), "(() => { const r = document.querySelector('#user').getBoundingClientRect(); const m = document.documentElement.lastElementChild; return [m.localName, r.x + 80, r.bottom + 24] })()");
      must(at[0] === "div", `there is no menu: ${at}`);
      const v = (await views()).find((v) => v.name === view(id));
      const [x, y] = [0, 1].map((i) => (v.corner[i] + v.at[i]) / v.scale + at[i + 1]);
      execFileSync("osascript", ["-l", "JavaScript", join(here, "mac-mouse.js"), "click", String(x), String(y)]);
      await until("Passwords over the page", async () => (await state()).panel === "site");
      const on = await panel();
      await until("the login", () => js(on, `!!document.querySelector('button[aria-label^="Fill"]')`));
      await sleep(1200);
      pic("menu-panel");
      await click(on, 'button[aria-label^="Fill"]');
      await until("the password", () => js(view(id), "document.querySelector('#pass').value === 'open-Sesame-9'"));
    });
    await check("a new password is offered to be kept", async () => {
      await go(`${one}/form`);
      const id = await active();
      await click(view(id), "#user");
      type("bert");
      code(48);
      type("another-One-55");
      await click(view(id), "#send");
      await until("the next page", async () => (await tab(id)).title === "Done");
      await sleep(2500);
      pic("save-bar");
      const shown = await js(view(id), "[...document.documentElement.children].map((e) => e.localName)");
      await web("panel", { text: "site" });
      const on = await panel();
      await until("the question", () => js(on, `document.querySelector('[data-testid="save-offer"]')?.innerText.includes("bert")`));
      pic("save-panel");
      await click(on, '[data-testid="save-offer"] .btn-primary');
      await sleep(1500);
      await web("panel", { text: null });
      await go(`${one}/form?later`);
      await until("its number", async () => (await state()).badge, 20);
      must(shown.length > 2, `there was no bar on the page: ${shown}`);
    });
    await check("a passkey is made and used", async () => {
      await go(page);
      const id = await active();
      await js(view(id), `(addEventListener("click", () => navigator.credentials.create({ publicKey: { rp: { id: "localhost", name: "The form" }, user: { id: new Uint8Array([1, 2, 3]), name: "anna", displayName: "Anna" }, challenge: new Uint8Array(32), pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { residentKey: "required" } } }).then((c) => (window.made = c.id), (e) => (window.made = "no: " + e.name + " " + e.message)), { once: true }), true)`);
      await click(view(id), "#words");
      await until("the question", async () => (await state()).panel === "passkey", 12);
      const on = await panel();
      const says = await until("its words", async () => (await text(on)).trim());
      await sleep(1200);
      pic("passkey");
      await inSight(on);
      console.log("  says:", JSON.stringify(says.slice(0, 300)));
      await click(on, "button.primary, button.btn-primary");
      const made = await until("passkey", () => js(view(id), "window.made"), 20);
      must(!made.startsWith("no"), made);
      await js(view(id), `(addEventListener("click", () => navigator.credentials.get({ publicKey: { rpId: "localhost", challenge: new Uint8Array(32) } }).then((c) => (window.used = c.id), (e) => (window.used = "no: " + e.name + " " + e.message)), { once: true }), true)`);
      await click(view(id), "#words");
      await until("the question", async () => (await state()).panel === "passkey", 12);
      await sleep(1800);
      pic("passkey-use");
      await click(await panel(), "button.primary, button.btn-primary, button.row");
      const used = await until("its use", () => js(view(id), "window.used"), 20);
      must(used === made, used);
    });
    await check("the vault locks, and opens with its password", async () => {
      await web("vault-lock-now");
      await until("locked", async () => !(await state()).unlocked);
      await web("panel", { text: "site" });
      const on = await panel();
      await fill(on, "Vault password", MASTER);
      await tap(on, "Unlock");
      await until("open", async () => (await state()).unlocked, 30);
    });
    await check("bookmarks go to the vault", async () => {
      await go(`${one}/next`);
      await web("bookmark");
      await sleep(1000);
      return JSON.stringify(await web("bookmarks")).slice(0, 300);
    });
    await check("a page is kept as a PDF in Files", async () => {
      await go(`${one}/`);
      const r = await web("keep", { call: { kind: "pdf" } });
      must(JSON.stringify(r).includes("href"), r);
      return r;
    });
  },

  async shield() {
    await check("the ad blocker starts", () => until("it", async () => {
      const s = await web("shield", { call: { do: "settings" } });
      if (s.stage === "failed") throw new Error(JSON.stringify(s));
      return s.stage === "ready" && s;
    }, 280));
    await check("an advert is stopped and the rest is not", async () => {
      await go(`${one}/ads`);
      const id = await active();
      // Ready means that it stops something, not only that it is there.
      const r = await until("answers", () => js(view(id), "window.ad1 && window.ok1 && [window.ad1, window.ok1]"), 20);
      must(r[0] === "stopped" && r[1] === "came", r);
      return [r, await web("shield", { call: { do: "page" } })];
    });
    const fresh = async (how, name) => {
      if (how === "peek") await web("peek", { text: `${one}/ads?${name}` });
      else await web("new", { text: `${one}/ads?${name}` });
      await sleep(300);
      const on = view(how === "peek" ? (await state()).peek.id : await active());
      const r = await until("answers", () => js(on, "window.ad1 && window.ok1 && [window.ad1, window.ok1]"), 20);
      await web(how === "peek" ? "peek-end" : "close");
      must(r[0] === "stopped" && r[1] === "came", `${name}: ${r}`);
    };
    await check("and in a new tab, and a quick look", async () => {
      await fresh("new", "new");
      await fresh("new", "another");
      await fresh("peek", "peek");
    });
    await check("at its strongest its place on the page is gone too", async () => {
      await web("shield", { call: { do: "site", site: "one.test", level: 3, reload: true } });
      await sleep(1500);
      const id = await active();
      await until("nothing there", () => js(view(id), "getComputedStyle(document.querySelector('#ad')).display === 'none'"), 8);
    });
    await check("a site can be left alone", async () => {
      await web("shield", { call: { do: "site", site: "one.test", level: 0, reload: true } });
      const id = await active();
      await sleep(2500);
      const r = await until("answers", () => js(view(id), "window.ad1 && window.ok1 && [window.ad1, window.ok1]"), 20);
      must(r[0] !== "stopped" && r[1] === "came", r);
      must((await state()).shield.level === 0, (await state()).shield);
      await web("shield", { call: { do: "site", site: "one.test", level: 2, reload: true } });
      return r;
    });
    await check("a machine at home is left alone by itself", async () => {
      await go(`http://localhost:${SITES}/ads`);
      const id = await active();
      const r = await until("answers", () => js(view(id), "window.ad1 && window.ok1 && [window.ad1, window.ok1]"), 20);
      must(r[0] !== "stopped" && r[1] === "came", r);
      must((await js(view(id), "getComputedStyle(document.querySelector('#ad')).display")) !== "none", "its place is hidden");
      return r;
    });
    await check("it is ready at once after a restart", async () => {
      await sleep(1000);
      await quit();
      const t = Date.now();
      await start();
      await until("it", async () => (await web("shield", { call: { do: "settings" } })).stage === "ready", 60);
      const ready = Date.now() - t;
      await go(`${one}/ads?again`);
      const id = await active();
      const r = await until("answers", () => js(view(id), "window.ad1 && window.ok1 && [window.ad1, window.ok1]"), 20);
      must(r[0] === "stopped", r);
      await fresh("new", "after");
      return `${ready} ms`;
    });
  },

  async more() {
    await go(`${one}/`);
    const first = await active();
    await web("new", { text: `${one}/next` });
    const second = await active();
    await until("the second", async () => (await tab(second)).title === "Next");
    const place = async (id) => (await views()).find((v) => v.name === view(id));
    await check("two pages side by side", async () => {
      await web("split", { id: first });
      await sleep(1200);
      pic("split");
      const [a, b] = [await place(first), await place(second)];
      const apart = a.at[0] + a.size[0] <= b.at[0] + 1 || b.at[0] + b.size[0] <= a.at[0] + 1;
      must(apart && a.size[0] > 200 && b.size[0] > 200, [a, b]);
      for (const id of [first, second]) must((await js(view(id), "document.visibilityState")) === "visible", `${id} is not seen`);
      await web("unsplit", { id: first, on: true });
      await sleep(600);
      must((await place(await active())).size[0] > a.size[0] * 1.5, await place(await active()));
    });
    await check("a group of tabs, a pinned tab, and one without sound", async () => {
      const g = await web("group", { id: second });
      await web("group-set", { group: g, text: "Trip", colour: 2 });
      await web("pin", { id: first, on: true });
      await web("mute", { id: second, on: true });
      const s = await state();
      const [a, b] = [first, second].map((id) => s.tabs.find((t) => t.id === id));
      must(a.pinned && b.group === g && b.muted && JSON.stringify(s).includes("Trip"), s);
      await sleep(500);
      pic("group");
      await web("pin", { id: first, on: false });
      await web("group-close", { group: g });
      must(!(await state()).tabs.some((t) => t.id === second), "it is still there");
    });
    await check("a page is turned into another language, and back", async () => {
      await web("select", { id: first });
      await web("turn", { id: first, text: "Loud", kind: "de" });
      const words = () => js(view(first), "document.querySelector('h1').innerText");
      await until("the other words", async () => (await words()) === "FRONT PAGE", 20);
      pic("turned");
      must((await js(view(first), "document.querySelector('#next').getAttribute('href')")) === "/next", "its links are others");
      await web("turn", { id: first, on: false });
      await until("its own words", async () => (await words()) === "Front page");
    });
    await check("bookmarks and the history come along from Chrome", async () => {
      const found = await web("import", { call: { do: "find" } });
      must(found.length === 1, found);
      const r = await web("import", { call: { do: "start", from: found[0].id, bookmarks: true, history: true, place: "bar" } });
      must(r.bookmarks.added === 2 && r.history.visits === 2, r);
      const bar = JSON.stringify(await web("bookmarks"));
      must(bar.includes("bread.test"), bar);
      const past = JSON.stringify(await web("history", { call: { do: "list", text: "sourdough" } }));
      must(past.includes("bread.test"), past);
      await web("import", { call: { do: "undo" } });
      must(!JSON.stringify(await web("bookmarks")).includes("bread.test"), "they stay");
      return r;
    });
    await check("it knows whether it is the Mac's browser", async () => {
      must((await web("default")) === false, "it says it is");
    });
  },

  // What the server has it do when something is booked.
  async booking() {
    const step = async (tool, args = {}, more = {}) => {
      const r = await ask({ do: "book", tool, args, ...more });
      if (r.error) throw new Error(`${tool}: ${r.error}`);
      return r.r;
    };
    const window = async () => (await views()).filter((v) => v.window.startsWith("booking"));
    await check("a machine at home is not for a booking", async () => {
      const r = await step("open", { url: `${one}/form` }).catch((e) => e.message);
      must(typeof r === "string" && !r.includes("did not answer"), r);
      return r;
    });
    await check("it opens a page out of sight and reads it", async () => {
      const r = await step("open", { url: "https://example.com/" });
      must(r.text.includes("Example Domain"), r);
      const all = await window();
      must(all.length >= 2, all);
      pic("booking-away");
      return [r.text.slice(0, 200), all.map((v) => [v.name, v.corner, v.size])];
    });
    await check("it looks at it", async () => {
      const r = await step("look");
      must(r.image > 3000, r);
      return r.image;
    });
    await check("it presses a link", async () => {
      const at = Number(/\[(\d+)/.exec((await step("read")).text)?.[1]);
      const r = await step("click", { target: at });
      must(r.text?.includes("iana.org") || r.ask, r);
      return JSON.stringify(r).slice(0, 300);
    });
    await check("the person can look on, and it is put away again", async () => {
      await ask({ do: "book", show: true });
      await sleep(2000);
      pic("booking-seen");
      const at = (await window()).map((v) => v.corner);
      must(at.every(([x, y]) => x >= 0 && y >= 0), at);
      await ask({ do: "book", end: true });
      await until("its end", async () => !(await window()).some((v) => v.url.startsWith("https:")));
    });
  },

  async spaces() {
    await go(`${one}/keep`);
    await check("a private window, with cookies of its own", async () => {
      await web("private", { text: `${one}/keep` });
      const v = await until("its page", async () => (await views()).find((v) => v.name.startsWith("private") || /private/.test(v.url)), 20);
      await sleep(2500);
      pic("private");
      const its = (await views()).filter((w) => w.window === v.window);
      const page = its.find((w) => w.url.includes("/keep"));
      must(page, its);
      must((await js(page.name, "document.title")) === "Keep new none", await js(page.name, "document.title"));
      return its.map((v) => [v.name, v.url]);
    });
    await check("it closes, and nothing of it stays", async () => {
      const was = (await views()).filter((v) => v.name.startsWith("private")).length;
      // The last tab leaves an empty one, as on Windows.
      press("w");
      await until("empty tab", async () => !(await views()).some((v) => v.url.includes("/keep") && v.window.startsWith("private")));
      await sleep(500);
      inApp(`click (first button of (first window whose title contains "rivate") whose subrole is "AXCloseButton")`);
      await until("its end", async () => !(await views()).some((v) => v.name.startsWith("private")), 10);
      return was;
    });
    await check("profiles: another one has its own tabs and cookies", async () => {
      await web("profiles-on", { on: true });
      const work = { no: await web("profile-add", { text: "Work", kind: "work" }) };
      await web("profile", { id: work.no });
      await until("it", async () => (await state()).profile?.now === work.no);
      const t = await go(`${one}/keep`);
      must(t.title === "Keep new none", t);
      pic("profile");
      await web("profile", { id: 0 });
      await until("the first", async () => (await state()).profile?.now === 0);
      const r = await web("profile-remove", { id: work.no });
      must((await state()).profile.list.length === 1, (await state()).profile);
      return r;
    });
  },

  async agent() {
    const tool = (tool, args = {}, more = {}) => web("agent", { chat: "test-chat", call: { tool, args, ...more } });
    await go(`${one}/form`);
    await check("it opens a page and reads it", async () => {
      const r = await tool("open", { url: `${one}/form` }, { allowed: "one.test" });
      must(JSON.stringify(r).includes("Form"), r);
      const t = await tool("read");
      must(JSON.stringify(t).includes("Send"), t);
      return t;
    });
    await check("a button that sends a password is left to the person", async () => {
      const at = Number(/\[(\d+) button\]/.exec(JSON.stringify(await tool("read")))?.[1]);
      const r = await tool("click", { target: at }, { allowed: "Send" });
      must(r.ask?.why === "sign_in", r);
    });
    await check("it types and presses a button", async () => {
      const opened = JSON.stringify(await tool("open", { url: `${one}/ask` }, { allowed: "one.test" }));
      const tab = Number(/Tab (\d+)/.exec(opened)?.[1]);
      const t = JSON.stringify(await tool("read", { tab }));
      const at = (what) => Number(new RegExp(`\\[(\\d+) [^\\[]*${what}`).exec(t)?.[1]);
      console.log("  sees:", t.slice(0, 800));
      const r = await tool("type", { tab, target: at("Name"), text: "anna" }, { allowed: "one.test" });
      const p = await tool("click", { tab, target: at("Look up") }, { allowed: "one.test" });
      await until("next page", async () => (await state()).tabs.some((t) => t.url.includes("user=anna"))).catch((e) => must(false, `${e.message}: ${JSON.stringify([r, p])}`));
      return [r, p].map((r) => JSON.stringify(r).slice(0, 200));
    });
    await check("it looks at a page", async () => {
      const r = JSON.stringify(await tool("look"));
      must(r.length > 3000, r.slice(0, 300));
    });
  },
};

const todo = wanted.length ? wanted : Object.keys(parts).filter((p) => p !== "filling" || built);
try {
  for (const name of todo) {
    console.log(`--- ${name}`);
    data = undefined;
    try {
      await start(name === "more" ? { PP_IMPORT_ROOT: chrome() } : name === "filling" ? { PP_SAYS_YES: "1" } : {});
      await parts[name]();
      pic(`end-${name}`);
    } catch (e) {
      results.push([false, name]);
      console.log(`FAILED  ${name} as a whole: ${e.stack}`);
      pic(`failed-${name}`);
    }
    await quit().catch((e) => console.log(e.message));
  }
} finally {
  app?.kill("SIGKILL");
}
const bad = results.filter(([ok]) => !ok);
console.log(`\n${results.length - bad.length} of ${results.length} as they should be`);
for (const [, name] of bad) console.log(`  not: ${name}`);
if (bad.length) console.log(log().split("\n").filter((l) => /WARN|ERROR|panick|not end well|not deleted yet/.test(l)).slice(-60).join("\n"));
process.exit(bad.length ? 1 : 0);
