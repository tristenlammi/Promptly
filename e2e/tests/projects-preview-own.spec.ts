// Promptly Projects, the live preview at an address of its own, in the real
// page and through the real web server (nginx). The stack is reached at
// http://localhost:<port>, so each preview is shown at
// http://<label>.localhost:<port>/ (a browser sends every *.localhost name to
// this machine): an origin of its own, with the app at its root.
//
// The stand-in app (lib/fakePreview.ts: a function behind the runner
// protocol) does what a real app does and the boxed preview cannot allow: it
// keeps a count in localStorage, sets a cookie from a script and one from a
// sign-in form (which asks for a parent Domain, taken off on the way), uses
// root-absolute links, and opens a WebSocket.
//
// Covered: all of that works, in the Preview pane's frame and in a tab of its
// own; the page is still not Promptly (another origin: it cannot read the
// page around it, sees no cookie of Promptly's, cannot call Promptly's API as
// the person signed in, and cannot plant a cookie on Promptly's address);
// Promptly's own cookies never reach the app and the way in never does
// either; the address by itself opens nothing (a stranger, and the owner
// without a ticket); what the web server really sends; the admin's "Preview
// address" setting; the boxed preview as the fallback, saying what will not
// work; Stop closing the address at once.
//
// Set PROJECTS_SHOTS=<folder> to keep screenshots (prev2-*.png).
import fs from "node:fs";
import path from "node:path";

import { type APIResponse, type Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";
import { type Ask } from "../lib/fakePreview";
import { FakeRunner } from "../lib/fakeRunner";
import { BASE_URL } from "../lib/stack";

const SHOTS = process.env.PROJECTS_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `prev2-${name}.png`) });
}

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/chat");
  await ready(page);
  return (await seen).headers()["authorization"];
}
const call = (page: Page, auth: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, data?: unknown): Promise<APIResponse> =>
  page.request.fetch(`/api${url}`, { method, headers: { Authorization: auth }, data });

const MODEL = "e2e-mock-tools";
const PORT = new URL(BASE_URL).port;
const OWN = new RegExp(`^http://pv[a-z2-7]{52}\\.localhost:${PORT}$`);

// What the app's page finds out about where it is. Each line is put on the page in its own words.
const APP_JS = `
const tell = (id, text) => { document.getElementById(id).textContent = text; };
let storage = "storage blocked";
try { const n = Number(localStorage.getItem("visits") || 0) + 1; localStorage.setItem("visits", String(n)); storage = "visits " + n; } catch {}
let around = "page around it open";
try { void window.parent.document.title; if (window.parent === window) around = "no page around it"; } catch { around = "page around it blocked"; }
tell("iso", "origin " + window.origin + " · " + storage + " · " + around);
document.cookie = "seen=1; Path=/";
document.cookie = "kept=1; Path=/; SameSite=None; Secure";
// A cookie for the name above its own (Promptly's, on this machine): the browser must not take it.
document.cookie = "tossed=1; Domain=localhost; Path=/";
tell("cookie", "cookies: " + document.cookie);
const ws = new WebSocket("ws://" + location.host + "/hmr");
ws.onmessage = (e) => tell("ws", "socket: " + e.data);
ws.onopen = () => ws.send("ping");
Promise.all([
  fetch("${BASE_URL}/api/auth/me", { credentials: "include" }).then((r) => "answered " + r.status).catch(() => "unreachable"),
  fetch("${BASE_URL}/api/auth/refresh", { method: "POST", credentials: "include" }).then((r) => "answered " + r.status).catch(() => "unreachable"),
]).then(([me, refresh]) => tell("api", "promptly me " + me + " · refresh " + refresh));
fetch("/whoami").then((r) => r.json()).then((w) => tell("who", w.session ? "signed in as " + w.session : "not signed in"));
`;
const page1 = (title: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="/static/style.css"></head>` +
  `<body><h1 id="title">${title}</h1><p id="iso">checking</p><p id="cookie">checking</p><p id="ws">no socket</p><p id="api">asking</p><p id="who">asking</p>` +
  `<p><a id="cart" href="/cart">Cart</a></p><form method="post" action="/login"><button id="login">Sign in</button></form>` +
  `<script src="/static/app.js"></script></body></html>`;

const cookieOf = (ask: Ask) => ask.headers.find(([k]) => k.toLowerCase() === "cookie")?.[1] ?? "";
const html: [string, string][] = [["Content-Type", "text/html; charset=utf-8"]];

/** A small shop: a front page, a cart, a sign-in that sets a cookie, and "who am I" by that cookie. */
function shop(ask: Ask) {
  const at = ask.path.split("?")[0];
  const session = /(?:^|; )session=([^;]+)/.exec(cookieOf(ask))?.[1] ?? null;
  if (at === "/") return { headers: html, body: page1("Shop") };
  if (at === "/static/app.js") return { headers: [["Content-Type", "text/javascript"]] as [string, string][], body: APP_JS };
  if (at === "/static/style.css") return { headers: [["Content-Type", "text/css"]] as [string, string][], body: "h1 { color: rgb(0, 128, 128); } body { margin: 2rem; font-family: sans-serif; }" };
  if (at === "/cart") return { headers: html, body: `<!doctype html><meta charset="utf-8"><h1 id="title">Your cart</h1><a id="home" href="/">Shop</a>` };
  if (at === "/login" && ask.method === "POST") {
    // Asks for the name above its own, as an app written for one site might: taken off on the way to the browser.
    return { status: 303, headers: [["Location", "http://localhost:5173/account"], ["Set-Cookie", "session=sam; Path=/; HttpOnly; Domain=localhost"], ["Set-Cookie", "promptly_refresh=planted; Path=/api/auth"]] as [string, string][], body: "" };
  }
  if (at === "/account") return { headers: html, body: `<!doctype html><meta charset="utf-8"><h1 id="title">${session ? `Signed in as ${session}` : "Not signed in"}</h1><a id="home" href="/">Shop</a>` };
  if (at === "/whoami") return { headers: [["Content-Type", "application/json"]] as [string, string][], body: JSON.stringify({ session }) };
  return { status: 404, headers: html, body: "<h1 id='title'>No such page</h1>" };
}

test("a preview at an address of its own: the app's storage, cookies, links and socket work, and it is still not Promptly", async ({ dana, browser }) => {
  test.setTimeout(300_000);
  const auth = await bearer(dana);
  const before = await (await call(dana, auth, "GET", "/admin/projects/settings")).json();
  expect((await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: true })).ok()).toBe(true);
  const providers = await (await call(dana, auth, "GET", "/models")).json();
  const mock = providers.find((p: { name: string }) => p.name === "E2E Mock");
  expect(mock, "the E2E Mock provider").toBeTruthy();

  const pc = new FakeRunner(`e2e PVO ${stamp}`, "shop-app", { "index.html": "<h1 id='title'>A folder of pages</h1>" });
  const tidy = async () => {
    const mine = ((await (await call(dana, auth, "GET", "/projects")).json()).projects ?? []) as { id: string; name: string }[];
    for (const p of mine) if (p.name.startsWith("E2e own preview")) await call(dana, auth, "DELETE", `/projects/${p.id}`);
    const runners = ((await (await call(dana, auth, "GET", "/projects/runners")).json()).runners ?? []) as { id: string; name: string }[];
    for (const r of runners) if (r.name.startsWith("e2e PVO")) await call(dana, auth, "DELETE", `/projects/runners/${r.id}`);
  };
  try {
    await tidy();
    expect((await call(dana, auth, "PUT", "/admin/usage/prices", { provider_id: mock.id, model_id: MODEL, input_usd_per_mtok: 1, output_usd_per_mtok: 2 })).ok()).toBe(true);
    const started = await pc.askToPair();
    expect((await call(dana, auth, "POST", `/projects/runners/connect/code/${started.code}/approve`)).ok()).toBe(true);
    const rid = await pc.collect(started);
    await pc.up();
    const picked = await (await call(dana, auth, "POST", `/projects/runners/${rid}/pick-folder`)).json();
    expect(picked.picked).toBe(true);
    const made = await call(dana, auth, "POST", "/projects", { name: `E2e own preview ${stamp}`, runner_id: rid, folder_id: picked.folder.id, budget_micros: 5_000_000 });
    expect(made.status(), await made.text()).toBe(201);
    const projectId = (await made.json()).id as string;
    pc.preview.socketHello = "hello";
    pc.preview.apps[5173] = shop;

    // ---- the app on a port, shown at an address of its own
    await dana.setViewportSize({ width: 1440, height: 900 });
    await dana.goto(`/projects/p/${projectId}`);
    await dana.getByTestId("preview-toggle").click();
    const pane = dana.getByTestId("preview");
    await pane.getByTestId("preview-port-5173").click();
    // The pane's frame holds a small page of Promptly's own, and that frames the preview's own address.
    const boxedFrame = dana.frameLocator('[data-testid="preview-frame"]');
    const frame = boxedFrame.frameLocator("iframe");
    await expect(frame.locator("#title")).toHaveText("Shop");
    await expect(pane.getByTestId("preview-address")).toHaveAttribute("data-address", "own");
    await expect(pane.getByTestId("preview-address")).toHaveText("Own address");
    await expect(pane.getByTestId("preview-address")).toHaveAttribute("title", /an address of its own, so the app's sign-ins, saved data and cookies work/);
    await expect(pane.getByTestId("preview-boxed-why")).toHaveCount(0);
    // The frame is on the preview's own origin, entered with a one-time ticket; it may not move the tab around it.
    const src = (await dana.getByTestId("preview-frame").getAttribute("src"))!;
    expect(src).toMatch(/^\/api\/projects\/preview-frame\?h=pv[a-z2-7]{52}\.localhost%3A\d+#t=[A-Za-z0-9_-]{40,}&to=%2F$/);
    const inner = dana.frames().find((f) => f.url().includes(".localhost:") && f.parentFrame()?.url().includes("/api/projects/preview-frame"))!;
    const origin = new URL(inner.url()).origin;
    expect(origin).toMatch(OWN);
    expect(new URL(src, BASE_URL).searchParams.get("h")).toBe(new URL(origin).host);
    // Promptly's own content policy is as it was: it frames only itself, and the framing page names only this preview.
    const policies = await dana.evaluate(async (frameSrc) => {
      const [app, shell] = await Promise.all([fetch("/chat"), fetch(frameSrc.split("#")[0])]);
      return { app: app.headers.get("content-security-policy") ?? "", shell: shell.headers.get("content-security-policy") ?? "" };
    }, src);
    expect(policies.app).toContain("frame-src 'self' blob: https://www.youtube-nocookie.com;");
    expect(policies.app).not.toContain("localhost");
    expect(policies.shell).toContain(`frame-src http://${new URL(origin).host} https://${new URL(origin).host};`);
    expect(policies.shell).toContain("frame-ancestors 'self'");
    const sandbox = (await dana.getByTestId("preview-frame").getAttribute("sandbox")) ?? "";
    expect(sandbox.split(" ").sort()).toEqual(["allow-downloads", "allow-forms", "allow-modals", "allow-popups", "allow-same-origin", "allow-scripts"]);
    const host = new URL(origin).host;

    // Its stylesheet and script came by root-absolute links; it has an origin and storage of its own; the
    // page around it is another origin's.
    await expect(frame.locator("#title")).toHaveCSS("color", "rgb(0, 128, 128)");
    await expect(frame.locator("#iso")).toHaveText(`origin ${origin} · visits 1 · page around it blocked`);
    // Its own cookies are its own. Nothing of Promptly's is there, nor the way in (a script can't read it), nor the
    // cookie it tried to set for the name above its own. One limit, the browser's: framed by a page of another site
    // (localhost and <label>.localhost are two sites), a cookie a SCRIPT sets is kept only if it says
    // SameSite=None; Secure. Cookies the app's server sets are adjusted on the way (the sign-in below), and in a
    // tab of its own there is no such limit (further down).
    await expect(frame.locator("#cookie")).toHaveText("cookies: kept=1");
    // Its WebSocket reaches the app, both ways.
    await expect(frame.locator("#ws")).toHaveText("socket: PING");
    // Promptly's API, asked from the app's page with "include my cookies": the browser refuses to hand the answer over.
    await expect(frame.locator("#api")).toHaveText("promptly me unreachable · refresh unreachable");
    await expect(frame.locator("#who")).toHaveText("not signed in");
    await shot(dana, "01-own-address");

    // What the app was really sent: its own cookie, and nothing of Promptly's.
    const sentTo = (p: string) => pc.preview.asked.filter((a) => a.path === p).at(-1)!;
    const who = sentTo("/whoami");
    expect(cookieOf(who)).toContain("kept=1");
    for (const a of pc.preview.asked) {
      const all = JSON.stringify(a.headers).toLowerCase();
      expect(all).not.toContain("promptly");
      expect(all).not.toContain(auth.slice(7, 40).toLowerCase());
    }
    expect(pc.preview.asked.map((a) => a.path)).toEqual(expect.arrayContaining(["/", "/static/style.css", "/static/app.js", "/whoami"]));

    // ---- a root-absolute link inside the app
    await frame.locator("#cart").click();
    await expect(frame.locator("#title")).toHaveText("Your cart");
    expect(sentTo("/cart").method).toBe("GET");
    await frame.locator("#home").click();
    await expect(frame.locator("#iso")).toHaveText(`origin ${origin} · visits 2 · page around it blocked`); // its storage was kept

    // ---- hidden, the app is not kept running in a frame nobody sees; shown again, it comes back with a new way in
    await dana.getByTestId("side-crew").click();
    await expect(dana.getByTestId("preview-frame")).toHaveCount(0);
    await dana.getByTestId("preview-toggle").click();
    await expect(frame.locator("#title")).toHaveText("Shop");
    const again = (await dana.getByTestId("preview-frame").getAttribute("src"))!;
    expect(again).toMatch(/#t=[A-Za-z0-9_-]{40,}&to=/);
    expect(again.split("#t=")[1]).not.toBe(src.split("#t=")[1]);
    await expect(frame.locator("#iso")).toHaveText(`origin ${origin} · visits 3 · page around it blocked`);

    // ---- signing in: a form, a cookie from the app, a redirect
    await frame.locator("#login").click();
    await expect(frame.locator("#title")).toHaveText("Signed in as sam");
    const login = sentTo("/login");
    expect(Object.fromEntries(login.headers.map(([k, v]) => [k.toLowerCase(), v])).origin).toBe("http://localhost:5173"); // to the app, its own page
    expect(cookieOf(sentTo("/account"))).toContain("session=sam");
    await shot(dana, "02-signed-in-inside-the-app");
    // The sign-in outlives a reload of the pane (a new way in each time) and the path box goes to a path of the app.
    await dana.getByTestId("preview-reload").click();
    await expect(frame.locator("#who")).toHaveText("signed in as sam");
    await expect(frame.locator("#iso")).toHaveText(`origin ${origin} · visits 4 · page around it blocked`);
    await dana.getByTestId("preview-path").fill("/account");
    await dana.getByTestId("preview-path").press("Enter");
    await expect(frame.locator("#title")).toHaveText("Signed in as sam");
    await dana.getByTestId("preview-path").fill("//evil.example/x");
    await dana.getByTestId("preview-path").press("Enter");
    await expect(frame.locator("#title")).toHaveText("No such page"); // a path of the app, not another site
    expect(new URL((await dana.getByTestId("preview-frame").getAttribute("src"))!, BASE_URL).searchParams.get("h")).toBe(new URL(origin).host);
    await dana.getByTestId("preview-path").fill("/");
    await dana.getByTestId("preview-path").press("Enter");
    await expect(frame.locator("#title")).toHaveText("Shop");

    // ---- the browser's cookie jar, as it really is
    const jar = await dana.context().cookies([BASE_URL, `${BASE_URL}/api/auth/refresh`, origin]);
    const atPromptly = (await dana.context().cookies([BASE_URL, `${BASE_URL}/api/auth/refresh`])).map((c) => c.name);
    const atPreview = await dana.context().cookies(origin);
    // Promptly's session cookie is for Promptly's own host only, and is not among the preview origin's.
    const refresh = jar.find((c) => c.name === "promptly_refresh")!;
    expect(refresh.domain).toBe("localhost");
    expect(atPreview.map((c) => c.name)).not.toContain("promptly_refresh");
    expect(atPreview.every((c) => c.domain === new URL(origin).hostname), "every cookie there is host-only on the preview's own name").toBe(true);
    // The app's cookies, and the one that let the browser in (which a script can't read), are the preview origin's only.
    const entry = atPreview.find((c) => c.name === "promptly-preview")!;
    expect(entry.httpOnly && entry.secure).toBe(true);
    expect(atPreview.map((c) => c.name)).toEqual(expect.arrayContaining(["kept", "session", "promptly-preview"]));
    for (const name of ["seen", "session", "tossed", "promptly-preview", "planted"]) expect(atPromptly).not.toContain(name);
    expect(jar.some((c) => c.name === "tossed"), "a cookie for the name above its own was not taken").toBe(false);
    expect(jar.some((c) => c.value === "planted"), "a cookie named like Promptly's own never reached the browser").toBe(false);
    // Promptly is still signed in, untouched.
    expect((await call(dana, auth, "GET", "/auth/me")).status()).toBe(200);

    // ---- the address by itself opens nothing
    const stranger = await browser.newContext();
    const theirs = await stranger.newPage();
    const gate = await theirs.goto(`${origin}/`);
    expect(gate!.status()).toBe(403);
    await expect(theirs.locator("body")).toContainText("Open this preview from Promptly");
    await expect(theirs.locator("#title")).toHaveCount(0);
    expect((await theirs.goto(`${origin}/__promptly/enter?t=not-a-ticket`))!.status()).toBe(403);
    // At that address there is no Promptly either: its API and its pages are not there.
    expect((await theirs.goto(`${origin}/api/health`))!.status()).toBe(403);
    expect((await theirs.goto(`${origin}/login`))!.status()).toBe(403);
    await shot(theirs, "03-the-address-alone-opens-nothing");
    await stranger.close();
    // The owner's own browser session does not open it either: only a ticket does.
    expect((await dana.request.fetch(`${BASE_URL}/`, { headers: { Host: host, Authorization: auth }, maxRedirects: 0 })).status()).toBe(403);

    // ---- in a tab of its own
    const popup = dana.waitForEvent("popup");
    await dana.getByTestId("preview-open").click();
    const tab = await popup;
    await expect(tab.locator("#title")).toHaveText("Shop");
    expect(new URL(tab.url()).origin).toBe(origin);
    expect(new URL(tab.url()).pathname).toBe("/");
    await expect(tab.locator("#iso")).toHaveText(new RegExp(`^origin ${origin.replace(/\./g, "\\.")} · visits \\d+ · no page around it$`));
    await expect(tab.locator("#api")).toHaveText("promptly me unreachable · refresh unreachable");
    await expect(tab.locator("#ws")).toHaveText("socket: PING");
    expect(await tab.evaluate(() => window.opener)).toBeNull(); // it cannot steer the Promptly tab it came from
    // Here every cookie the app's script sets is kept (the app's own site is the tab's site), still none of Promptly's.
    await expect(tab.locator("#cookie")).toHaveText(/^cookies: (?=.*\bseen=1\b)(?=.*\bkept=1\b)(?!.*promptly)(?!.*tossed)/);
    expect(await tab.evaluate(() => document.cookie)).not.toContain("promptly");
    // What the web server really sends there: the app's page, not boxed, kept out of search engines, and no cookie of Promptly's.
    const sent = await tab.evaluate(async () => {
      const r = await fetch("/", { cache: "no-store" });
      return { status: r.status, csp: r.headers.get("content-security-policy"), robots: r.headers.get("x-robots-tag"), referrer: r.headers.get("referrer-policy"), frame: r.headers.get("x-frame-options") };
    });
    expect(sent).toEqual({ status: 200, csp: null, robots: "noindex, nofollow", referrer: "same-origin", frame: null });
    await shot(tab, "04-in-a-tab-of-its-own");

    // ---- Stop: the address is dead at once, for the browsers that were let in too
    await dana.getByTestId("preview-stop").click();
    await expect(pane).toContainText("Nothing is running yet.");
    const gone = await tab.reload();
    expect(gone!.status()).toBe(404);
    await expect(tab.locator("body")).toContainText("This preview isn't open");
    await tab.close();

    // ---- the admin's setting
    await dana.goto("/admin?tab=projects");
    const card = dana.getByTestId("preview-address-card");
    await expect(card).toContainText("previews get an address of their own with nothing to set");
    await expect(card).toContainText("Not set: away from localhost, previews are boxed.");
    await card.getByTestId("preview-domain").fill("preview.example.org");
    await expect(card.getByTestId("preview-domain-save")).toBeDisabled(); // not a wildcard
    await card.getByTestId("preview-domain").fill("*.preview-e2e.invalid");
    await card.getByTestId("preview-domain-test").click();
    await expect(card.getByTestId("preview-domain-tested")).toContainText("did not reach this Promptly over https", { timeout: 20_000 });
    await card.getByTestId("preview-domain-save").click();
    await expect(card).toContainText("Set: each preview is shown at its own name under preview-e2e.invalid.");
    await card.getByText("What to set up first").click();
    await expect(card).toContainText("One wildcard DNS record");
    await shot(dana, "05-admin-preview-address");
    expect((await (await call(dana, auth, "GET", "/projects/preview-address")).json()).domain).toBe("*.preview-e2e.invalid");
    await card.getByTestId("preview-domain").fill("");
    await card.getByTestId("preview-domain-save").click();
    await expect(card).toContainText("Not set: away from localhost, previews are boxed.");

    // ---- the fallback: boxed, and the pane says what will not work there
    await dana.evaluate(() => window.localStorage.setItem("promptly.preview.mode", "boxed"));
    await dana.goto(`/projects/p/${projectId}`);
    await dana.getByTestId("preview-toggle").click();
    await dana.getByTestId("preview").getByTestId("preview-port-5173").click();
    await expect(boxedFrame.locator("#title")).toHaveText("Shop");
    await expect(dana.getByTestId("preview-address")).toHaveAttribute("data-address", "boxed");
    await expect(dana.getByTestId("preview-boxed-why")).toContainText("This app can't save sign-ins or data in this preview.");
    await expect(dana.getByTestId("preview-frame")).toHaveAttribute("src", /^\/api\/projects\/pv\/[A-Za-z0-9_-]{40,}\/$/);
    expect(await dana.getByTestId("preview-frame").getAttribute("sandbox")).not.toContain("allow-same-origin");
    // Boxed, this app's own root-absolute links point at Promptly instead of at itself: its script never loads.
    await expect(boxedFrame.locator("#iso")).toHaveText("checking");
    await shot(dana, "06-boxed-fallback");
    await dana.evaluate(() => window.localStorage.removeItem("promptly.preview.mode"));
    await dana.getByTestId("preview-stop").click();
    await expect(dana.getByTestId("preview")).toContainText("Nothing is running yet.");

    // ---- on a phone-sized screen, on this computer: its own address too
    await dana.setViewportSize({ width: 390, height: 800 });
    await dana.reload();
    await dana.getByRole("tab", { name: "Preview" }).click();
    await dana.getByTestId("preview").getByTestId("preview-port-5173").click();
    await expect(frame.locator("#title")).toHaveText("Shop");
    await expect(dana.getByTestId("preview-address")).toHaveAttribute("data-address", "own");
    expect(await dana.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(dana, "07-phone-own-address");
    await dana.getByTestId("preview-stop").click();
    await expect(dana.getByTestId("preview")).toContainText("Nothing is running yet.");
  } finally {
    pc.down();
    await dana.evaluate(() => window.localStorage.removeItem("promptly.preview.mode")).catch(() => undefined);
    await tidy().catch(() => undefined);
    await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: before.enabled === true, preview_domain: before.preview_domain ?? "" }).catch(() => undefined);
  }
});
