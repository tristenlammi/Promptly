// Promptly Projects, the live preview, in the real page and through the real
// web server in front (nginx): the owner sees the project running, inside
// Promptly. The computer is the stand-in (lib/fakeRunner.ts + lib/fakePreview.ts):
// a "folder of pages" is files held in memory and an "app on a port" is a
// function, reached through the same runner protocol a real computer speaks.
//
// Covered: the Preview pane's empty state, "Serve this folder" and the page
// rendering in its frame (its own stylesheet and script loaded by relative
// links), that the previewed page is NOT Promptly (no origin, no storage, no
// cookies, can't read the page around it, can't call the API as the person
// signed in), a reload after the file changed, the path box, "Open in a new
// tab" (the same isolation, top-level), the headers the web server really
// sends, Stop, a port something is listening on offered and shown, the app's
// WebSocket passed through (its live reload reloading the page by itself),
// an agent starting a preview with preview_start, and the phone layout.
//
// This is the BOXED preview. Reached at localhost a preview would be shown at
// an address of its own instead (projects-preview-own.spec.ts), so this spec
// asks for the boxed one, the way a browser can ("promptly.preview.mode").
//
// Set PROJECTS_SHOTS=<folder> to keep screenshots (prev-*.png).
import fs from "node:fs";
import path from "node:path";

import { type APIResponse, type Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";
import { FakeRunner } from "../lib/fakeRunner";

const SHOTS = process.env.PROJECTS_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `prev-${name}.png`) });
}

/** The merged layout's own pictures (merge-*.png), beside the others. */
async function mergeShot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `merge-${name}.png`) });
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

// The page says, in its own words, what it can and cannot reach. A previewed
// page must not be able to do any of it.
const APP_JS = `
const tell = (id, text) => { document.getElementById(id).textContent = text; };
let storage = "storage open";
try { localStorage.setItem("x", "1"); } catch { storage = "storage blocked"; }
let cookies = "cookies open";
try { document.cookie = "a=b"; if (!document.cookie) cookies = "cookies blocked"; } catch { cookies = "cookies blocked"; }
let around = "page around it open";
try { void window.parent.document.title; if (window.parent === window) around = "no page around it"; } catch { around = "page around it blocked"; }
tell("iso", "origin " + window.origin + " · " + storage + " · " + cookies + " · " + around);
fetch("/api/auth/me", { credentials: "include" })
  .then((r) => tell("api", "promptly answered " + r.status))
  .catch(() => tell("api", "promptly unreachable"));
`;
const page1 = (title: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="style.css"></head>` +
  `<body><h1 id="title">${title}</h1><p id="iso">checking</p><p id="api">asking</p><p><a id="docs" href="docs/">The docs</a></p><script src="app.js"></script></body></html>`;

test("the owner sees the project running in a Preview pane that can never act as Promptly", async ({ dana, browser }) => {
  test.setTimeout(240_000);
  const auth = await bearer(dana);
  await dana.evaluate(() => window.localStorage.setItem("promptly.preview.mode", "boxed"));
  const before = await (await call(dana, auth, "GET", "/admin/projects/settings")).json();
  expect((await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: true })).ok()).toBe(true);
  const providers = await (await call(dana, auth, "GET", "/models")).json();
  const mock = providers.find((p: { name: string }) => p.name === "E2E Mock");
  expect(mock, "the E2E Mock provider").toBeTruthy();

  const pc = new FakeRunner(`e2e PV ${stamp}`, "shop-site", {
    "index.html": page1("Shop site"),
    "style.css": "h1 { color: rgb(0, 128, 128); font-family: sans-serif; } body { margin: 2rem; font-family: sans-serif; }",
    "app.js": APP_JS,
    "docs/index.html": '<!doctype html><meta charset="utf-8"><title>Docs</title><h1 id="title">The docs</h1><a href="../">Back</a>',
    ".env": "API_KEY=abcd1234efgh5678\n",
  });

  const tidy = async () => {
    const mine = ((await (await call(dana, auth, "GET", "/projects")).json()).projects ?? []) as { id: string; name: string }[];
    for (const p of mine) if (p.name.startsWith("E2e preview")) await call(dana, auth, "DELETE", `/projects/${p.id}`);
    const runners = ((await (await call(dana, auth, "GET", "/projects/runners")).json()).runners ?? []) as { id: string; name: string }[];
    for (const r of runners) if (r.name.startsWith("e2e PV")) await call(dana, auth, "DELETE", `/projects/runners/${r.id}`);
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
    const made = await call(dana, auth, "POST", "/projects", { name: `E2e preview ${stamp}`, runner_id: rid, folder_id: picked.folder.id, budget_micros: 5_000_000 });
    expect(made.status(), await made.text()).toBe(201);
    const projectId = (await made.json()).id as string;
    expect((await call(dana, auth, "PATCH", `/projects/${projectId}`, { model: { provider_id: mock.id, model_id: MODEL } })).ok()).toBe(true);

    // ---- nothing is running yet
    await dana.setViewportSize({ width: 1440, height: 900 });
    await dana.goto(`/projects/p/${projectId}`);
    await expect(dana.getByText("Ask for something to be done in shop-site")).toBeVisible();
    // The right side is one panel with two faces: the crew (with the quiet "History and notes" line) and the preview.
    const side = dana.getByTestId("side-panel");
    await expect(side).toHaveAttribute("data-side", "crew");
    await expect(dana.getByTestId("project-notes")).toBeVisible();
    await mergeShot(dana, "01-desktop-crew-side");
    await dana.getByTestId("preview-toggle").click();
    await expect(side).toHaveAttribute("data-side", "preview");
    await expect(dana.getByTestId("project-notes")).toBeHidden();
    await expect(dana.getByTestId("composer")).toBeVisible(); // the conversation and its message box stay
    const pane = dana.getByTestId("preview");
    await expect(pane).toContainText("Nothing is running yet.");
    await expect(pane).toContainText("Ask for a preview in the conversation, or start one:");
    await expect(pane.getByTestId("preview-folder")).toBeVisible();
    await expect(dana.getByText("Ask for something to be done in shop-site")).toBeVisible(); // the conversation stays beside it
    await shot(dana, "01-nothing-running");

    // ---- "Serve this folder": the page renders in its frame, by its own relative links
    await pane.getByTestId("preview-folder").click();
    const frame = dana.frameLocator('[data-testid="preview-frame"]');
    await expect(frame.locator("#title")).toHaveText("Shop site");
    await expect(frame.locator("#title")).toHaveCSS("color", "rgb(0, 128, 128)"); // its stylesheet loaded
    // ...and it is not Promptly: no origin, no storage, no cookies, no way to the page around it or to the API as the person signed in.
    await expect(frame.locator("#iso")).toHaveText("origin null · storage blocked · cookies blocked · page around it blocked");
    await expect(frame.locator("#api")).toHaveText("promptly unreachable");
    const sandbox = (await dana.getByTestId("preview-frame").getAttribute("sandbox")) ?? "";
    expect(sandbox).toContain("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");
    await expect(pane).toContainText("The project folder, as pages");
    // ...and the pane says it is boxed, and what that costs the app.
    await expect(pane.getByTestId("preview-address")).toHaveAttribute("data-address", "boxed");
    await expect(pane.getByTestId("preview-boxed-why")).toContainText("This app can't save sign-ins or data in this preview.");
    await shot(dana, "02-folder-of-pages");
    // The folder's pages came from the computer through the runner; a hidden file was never one of them.
    expect(pc.preview.opened[0]).toMatchObject({ static_dir: "" });
    expect(pc.preview.asked.map((a) => a.path)).toEqual(expect.arrayContaining(["/", "/style.css", "/app.js"]));

    // ---- a change to the file, and a reload
    pc.files["index.html"] = page1("Shop site, now open");
    await dana.getByTestId("preview-reload").click();
    await expect(frame.locator("#title")).toHaveText("Shop site, now open");
    await shot(dana, "03-after-a-change-and-reload");

    // ---- the path box
    await dana.getByTestId("preview-path").fill("/docs/");
    await dana.getByTestId("preview-path").press("Enter");
    await expect(frame.locator("#title")).toHaveText("The docs");
    await dana.getByTestId("preview-path").fill("//evil.example/x");
    await dana.getByTestId("preview-path").press("Enter");
    await expect(dana.getByTestId("preview-frame")).toHaveAttribute("src", /\/api\/projects\/pv\/[A-Za-z0-9_-]+\/evil\.example\/x$/); // a path of the app, not another site
    await dana.getByTestId("preview-path").fill("/");
    await dana.getByTestId("preview-path").press("Enter");
    await expect(frame.locator("#title")).toHaveText("Shop site, now open");

    // ---- what the web server really sends, and the page opened in a tab of its own
    const href = (await dana.getByTestId("preview-open").getAttribute("href"))!;
    expect(href).toMatch(/^\/api\/projects\/pv\/[A-Za-z0-9_-]{40,}\/$/);
    const raw = await dana.request.fetch(href, { headers: {} });
    expect(raw.status()).toBe(200);
    const headers = raw.headers();
    for (const policy of (headers["content-security-policy"] ?? "").split(/,\s*(?=sandbox)/)) {
      expect(policy).toMatch(/^sandbox /);
      expect(policy).not.toContain("allow-same-origin");
      expect(policy).toContain("frame-ancestors 'self'");
    }
    expect(headers["x-frame-options"]).toBeUndefined(); // or the pane's frame would be refused
    expect(headers["referrer-policy"]).toContain("no-referrer");
    expect(headers["set-cookie"]).toBeUndefined();
    expect(headers["access-control-allow-origin"]).toBe("*");
    const hidden = await dana.request.fetch(`${href}.env`);
    expect(hidden.status()).toBe(404);
    expect(await hidden.text()).not.toContain("abcd1234");
    // Signed in, in a tab of its own, it is still a page with no origin.
    const own = await dana.context().newPage();
    await own.goto(href);
    await expect(own.locator("#title")).toHaveText("Shop site, now open");
    await expect(own.locator("#iso")).toHaveText("origin null · storage blocked · cookies blocked · no page around it");
    await expect(own.locator("#api")).toHaveText("promptly unreachable");
    await shot(own, "04-in-a-tab-of-its-own");
    await own.close();
    // Someone with no session at all who holds the address sees the app and nothing else.
    const stranger = await browser.newContext();
    const theirs = await stranger.newPage();
    await theirs.goto(href);
    await expect(theirs.locator("#title")).toHaveText("Shop site, now open");
    expect((await theirs.request.get("/api/projects")).status()).toBe(401);
    await stranger.close();

    // ---- Stop: the address is dead at once
    await dana.getByTestId("preview-stop").click();
    await expect(pane).toContainText("Nothing is running yet.");
    expect((await dana.request.fetch(href)).status()).toBe(404);

    // ---- something is listening on a port in the sandbox: it is offered, and shown
    let version = "v1";
    const dev = () => ({
      body:
        `<!doctype html><meta charset="utf-8"><title>Dev</title><h1 id="title">Dev server ${version}</h1><p id="ws">no socket</p>` +
        `<script>const ws = new WebSocket(new URL("hmr", location.href.replace(/^http/, "ws")), "vite-hmr");` +
        `ws.onmessage = (e) => { if (e.data === "reload") location.reload(); else document.getElementById("ws").textContent = "socket: " + e.data + " (" + ws.protocol + ")"; };` +
        `ws.onopen = () => ws.send("ping");</script>`,
    });
    pc.preview.apps[5173] = dev;
    await expect(pane.getByTestId("preview-port-5173")).toContainText("Something is listening on 5173: preview it", { timeout: 15_000 });
    await shot(dana, "05-a-port-is-offered");
    await pane.getByTestId("preview-port-5173").click();
    await expect(frame.locator("#title")).toHaveText("Dev server v1");
    // The app's own WebSocket reaches it (through this server and the runner), both ways.
    await expect(frame.locator("#ws")).toHaveText(/socket: (connected|PING) \(vite-hmr\)/);
    await expect(frame.locator("#ws")).toHaveText("socket: PING (vite-hmr)");
    await expect(pane).toContainText("Port 5173 in the sandbox");
    await shot(dana, "06-an-app-on-a-port");
    // Live reload: the app tells its page to reload, and the page shows the change by itself.
    version = "v2";
    pc.preview.say("reload");
    await expect(frame.locator("#title")).toHaveText("Dev server v2");
    await dana.getByTestId("preview-stop").click();
    await expect(pane).toContainText("Nothing is running yet.");
    delete pc.preview.apps[5173];

    // ---- the agent starts one: "show me"
    pc.preview.commands["npm run dev"] = { port: 5173, app: () => ({ body: '<!doctype html><meta charset="utf-8"><h1 id="title">Started by the agent</h1>' }) };
    // (The crew is beside the conversation again: the line in the conversation is the way to the preview.)
    await dana.getByTestId("side-crew").click();
    await expect(side).toHaveAttribute("data-side", "crew");
    await expect(dana.getByTestId("project-notes")).toBeVisible();
    await dana.locator("#proj-prompt").fill("projpreview: show me the site");
    await dana.getByRole("button", { name: "Send" }).click();
    const turn = dana.getByTestId("turn").first();
    // An "Open preview" chip under the reply is the way to it; the step itself is in the folded activity line.
    await expect(turn).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    const line = turn.getByTestId("summary-preview");
    await expect(line).toHaveText(/Open preview/);
    await turn.getByTestId("activity-toggle").click();
    await expect(turn.getByTestId("preview-line")).toContainText("The AI started a preview of port 5173.");
    await turn.getByTestId("activity-toggle").click();
    await expect(dana.getByTestId("preview-frame")).toHaveCount(0); // nothing was put in front of the owner unasked
    await mergeShot(dana, "02-preview-line-in-the-conversation");
    await line.click();
    await expect(side).toHaveAttribute("data-side", "preview");
    await expect(frame.locator("#title")).toHaveText("Started by the agent", { timeout: 20_000 });
    await mergeShot(dana, "03-desktop-preview-side");
    await expect(turn).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    // The computer was told the path the app is shown under; the conversation never shows the key.
    const opened = pc.preview.opened.at(-1)!;
    expect(opened).toMatchObject({ command: "npm run dev" });
    expect(String(opened.base)).toMatch(/^\/api\/projects\/pv\/[A-Za-z0-9_-]{40,}\/$/);
    const key = String(opened.base).split("/")[4];
    expect(await turn.innerText()).not.toContain(key);
    await shot(dana, "07-started-by-the-agent");

    // ---- on a phone: a tab of its own
    await dana.setViewportSize({ width: 390, height: 800 });
    await dana.reload(); // as a phone opens it: the same preview is there, by the same address
    // Tabs for everything: Chat, Crew, Preview, Files, History.
    await expect(dana.getByRole("tab")).toHaveText(["Chat", "Crew", "Preview", "Files", "History"]);
    await expect(dana.getByTestId("turn").first().getByTestId("summary-preview")).toBeVisible({ timeout: 20_000 });
    await mergeShot(dana, "04-phone-chat");
    await dana.getByRole("tab", { name: "Preview" }).click();
    await expect(frame.locator("#title")).toHaveText("Started by the agent");
    await expect(dana.getByTestId("preview-stop")).toBeVisible();
    expect(await dana.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(dana, "08-phone");
    await mergeShot(dana, "05-phone-preview");
    // The crew and the history are still each a tab away, and the line in the conversation leads back here.
    await dana.getByRole("tab", { name: "Crew" }).click();
    await expect(dana.getByTestId("preview-frame")).toBeHidden();
    await dana.getByRole("tab", { name: "History" }).click();
    await expect(dana.getByTestId("open-history")).toBeVisible();
    await dana.getByRole("tab", { name: "Chat" }).click();
    await dana.getByTestId("turn").first().getByTestId("summary-preview").click();
    await expect(dana.getByRole("tab", { name: "Preview" })).toHaveAttribute("aria-selected", "true");
    await expect(frame.locator("#title")).toHaveText("Started by the agent");
    await dana.getByTestId("preview-stop").click();
    await expect(dana.getByTestId("preview")).toContainText("Nothing is running yet.");
    await expect(dana.getByTestId("preview")).toContainText("Serve this folder");
    await shot(dana, "09-phone-nothing-running");
    expect(pc.preview.stopped).toEqual(["npm run dev"]);
  } finally {
    pc.down();
    await dana.evaluate(() => window.localStorage.removeItem("promptly.preview.mode")).catch(() => undefined);
    await tidy().catch(() => undefined);
    await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: before.enabled === true }).catch(() => undefined);
  }
});
