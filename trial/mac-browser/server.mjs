// A pretend Promptly with one made-up vault, kept in memory, and the pages the trial browses.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

export const TOKEN = "made-up-device-token";
export const USER = "11111111-1111-4111-8111-111111111111";
const FLOOR = { alg: "argon2id", m: 65536, t: 3, p: 4 };

export function startVault(port, log) {
  let account = null;
  const sessions = new Set();
  const vaults = new Map();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    let text = "";
    for await (const c of req) text += c;
    const body = text && req.headers["content-type"]?.includes("json") ? JSON.parse(text) : null;
    const p = url.pathname.replace("/api/passwords", "");
    const send = (status, o) => {
      log(`${req.method} ${p} ${status} origin=${req.headers.origin ?? "-"}`);
      res.writeHead(status, o === undefined ? {} : { "Content-Type": "application/json" }).end(o === undefined ? undefined : JSON.stringify(o));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { detail: "no token" });
    const session = () => {
      const token = "s" + Math.random();
      sessions.add(token);
      const { auth_key, personal_vault_id, personal_vault_name, personal_vault_grant, ...a } = account;
      return { token, expires_at: new Date(Date.now() + 864e5).toISOString(), ...a, kit_confirmed: true, kit_checked_at: new Date().toISOString(), user_id: USER };
    };
    if (p === "/account" && req.method === "GET")
      return send(200, { user_id: USER, exists: !!account, account_id: account?.account_id ?? null, kdf: account?.kdf ?? null, salt: account?.salt ?? null, min_kdf: FLOOR, wrapped_keyset: account?.wrapped_keyset ?? null, preview: false, enabled: true, server_time: new Date().toISOString(), join: null });
    if (p === "/account" && req.method === "POST") {
      account = body;
      vaults.set(body.personal_vault_id, { id: body.personal_vault_id, kind: "personal", revision: 0, generation: 1, name: body.personal_vault_name, role: "manage", ...body.personal_vault_grant, granted_by: USER, member_generation: 1, accepted: true, member_count: 1, items: new Map() });
      return send(200, session());
    }
    if (p === "/session" && req.method === "POST") return body.auth_key === account?.auth_key ? send(200, session()) : send(401, { detail: "wrong" });
    if (!sessions.has(req.headers["x-vault-session"])) return send(401, { detail: "no session" });
    if (p === "/vaults" && req.method === "GET") return send(200, [...vaults.values()].map(({ items, ...v }) => v));
    const m = p.match(/^\/vaults\/([^/]+)\/(changes|items)$/);
    const v = m && vaults.get(m[1]);
    if (v && m[2] === "changes") {
      const since = Number(url.searchParams.get("since"));
      return send(200, { revision: v.revision, generation: v.generation, items: [...v.items.values()].filter((i) => i.revision > since), more: false });
    }
    if (v && m[2] === "items") {
      for (const w of body.items) v.items.set(w.id, { id: w.id, revision: ++v.revision, blob: w.blob ?? null, deleted: !!w.deleted, purged: !!w.purge, updated_at: new Date().toISOString() });
      return send(200, { revision: v.revision, applied: body.items.map((w) => w.id), conflicts: [] });
    }
    return send(404, { detail: "not here" });
  });
  return new Promise((r) => server.listen(port, "127.0.0.1", () => r(server)));
}

const ADS = `<!doctype html><title>A page with adverts</title>
<style>body{font:16px system-ui;margin:90px 40px}.adsbygoogle{display:block;width:728px;height:90px;background:#fc0}</style>
<h1>A page with adverts</h1><p>The yellow box stands for an advert.</p>
<ins class="adsbygoogle" id="box">ADVERT</ins><pre id="out"></pre>
<script>
const get = (name, src) => new Promise((done) => { const s = document.createElement("script"); s.onload = () => done([name, "loaded"]); s.onerror = () => done([name, "stopped"]); s.src = src + (src.includes("?") ? "&" : "?") + "n=" + Date.now(); document.head.append(s); });
window.look = async () => {
  const r = Object.fromEntries(await Promise.all([
    get("googlesyndication", "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"),
    get("doubleclick", "https://static.doubleclick.net/instream/ad_status.js"),
    get("analytics", "https://www.google-analytics.com/analytics.js"),
    get("ordinary", "https://cdnjs.cloudflare.com/ajax/libs/underscore.js/1.13.7/underscore-min.js"),
  ]));
  r.box = getComputedStyle(document.getElementById("box")).display;
  document.getElementById("out").textContent = JSON.stringify(r, null, 1);
  return r;
};
</script>`;
const PLAIN = `<!doctype html><title>Plain page</title><style>body{font:16px system-ui;margin:90px 40px}</style>
<h1>Plain page</h1><p>Words to look for: marmalade.</p><button id="b" style="position:fixed;left:200px;top:300px;width:200px;height:60px">Press me</button>
<script>window.pressed = 0; document.getElementById("b").onclick = () => window.pressed++;</script>`;

export function startSites(port, root) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const html = (t, more = {}) => res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...more }).end(t);
    if (url.pathname === "/ads") return html(ADS);
    if (url.pathname === "/plain") return html(PLAIN);
    const file = path.join(root, url.pathname.replace(/^\/(ext\/)?/, ""));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return void res.writeHead(404).end("not found");
    html(fs.readFileSync(file));
  });
  return new Promise((r) => server.listen(port, "127.0.0.1", () => r(server)));
}
