// Starts Chromium with the extension's test build, on local fixture pages.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { type BrowserContext, chromium, expect, type Frame, type Page } from "@playwright/test";

import { addLogin, BACKEND, BASE, fromMenu, go, makeUsers, MASTER, newEntry, onboard, opened, otherWaysIn, row, type User } from "../passwords-tests/helpers";

export { addLogin, BACKEND, BASE, fromMenu, go, makeUsers, MASTER, newEntry, onboard, opened, row };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXT = path.join(ROOT, "passwords", "extension", "dist", "chrome-test");
const SITE = path.join(ROOT, "passwords", "test-sites", "ext");

export const PORT_A = 8111;
export const PORT_B = 8112;

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json" };

export function startSite(): Promise<{ close: () => void }> {
  const servers = [PORT_A, PORT_B].map((port) =>
    http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      // A stand-in for a site's login API: answers with the status it's asked for.
      if (url.pathname === "/api/login") {
        res.writeHead(Number(url.searchParams.get("status") ?? 200), { "Content-Type": "application/json", "Timing-Allow-Origin": "*" }).end("{}");
        return;
      }
      const rel = url.pathname.replace(/^\/ext\//, "").replace(/^\//, "");
      const file = path.join(SITE, rel);
      if (!file.startsWith(SITE) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404).end("not found");
        return;
      }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "text/plain", "Cache-Control": "no-store", ...(rel.includes("sandboxed") ? { "Content-Security-Policy": "sandbox allow-scripts" } : {}) });
      fs.createReadStream(file).pipe(res);
    }).listen(port, "127.0.0.1"),
  );
  return Promise.all(servers.map((s) => new Promise((r) => s.listening ? r(null) : s.once("listening", r)))).then(() => ({ close: () => servers.forEach((s) => s.close()) }));
}

export type Rig = { ctx: BrowserContext; extId: string; dir: string; close: () => Promise<void> };

/** `executablePath` runs another Chromium browser that's installed here, with the same throwaway profile. */
export async function launch(dist: string = EXT, opts: { executablePath?: string; dir?: string } = {}): Promise<Rig> {
  const dir = opts.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "pw-ext-"));
  // Playwright's own full Chromium won't start on this machine (a Windows side-by-side
  // error, logged in DECISIONS.md), and branded Chrome ignores --load-extension. It does
  // take the DevTools route, with a throwaway profile, so this tests the real browser.
  const channel = process.env.PW_EXT_CHANNEL ?? "chrome";
  const ctx = await chromium.launchPersistentContext(dir, {
    ...(opts.executablePath ? { executablePath: opts.executablePath } : { channel }),
    headless: true,
    baseURL: BASE,
    ignoreDefaultArgs: ["--disable-extensions"],
    viewport: { width: 1280, height: 860 },
    // localhost counts as secure and hides what a plain http page lacks: http://nas.test doesn't.
    // One private address too, for what goes by the address and not the name (D154).
    args: ["--host-resolver-rules=MAP *.test 127.0.0.1, MAP 10.77.77.77 127.0.0.1", "--enable-unsafe-extension-debugging", "--disable-features=DisableLoadExtensionCommandLineSwitch"],
  });
  const browser = ctx.browser();
  if (!browser) throw new Error("No browser object for the persistent context");
  const cdp = await browser.newBrowserCDPSession();
  const loaded = (await cdp.send("Extensions.loadUnpacked" as never, { path: dist } as never)) as unknown as { id: string };
  const extId = loaded.id;
  return {
    ctx,
    extId,
    dir,
    close: async () => {
      await ctx.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function signIn(rig: Rig, user: User) {
  await rig.ctx.addCookies([{ name: "promptly_refresh", value: user.refresh, domain: "localhost", path: "/api/auth", httpOnly: true, secure: false, sameSite: "Strict", expires: Math.floor(Date.now() / 1000) + 86400 }]);
}

/** A vault on the web, then this extension connected and given the Secret Key. */
export async function connect(rig: Rig, user: User): Promise<string> {
  await signIn(rig, user);
  const web = await rig.ctx.newPage();
  const secret = await onboard(web);
  await web.close();

  const page = await rig.ctx.newPage();
  await page.goto(`chrome-extension://${rig.extId}/vault.html`);
  await page.getByLabel("Your server's address").fill(BASE);
  const approve = rig.ctx.waitForEvent("page");
  await page.getByRole("button", { name: "Connect" }).click();
  const tab = await approve;
  await tab.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(tab.getByText("You can close this and go back to the device.")).toBeVisible();
  await tab.close();

  await joinWithSheet(page, secret);
  await page.close();
  return secret;
}

export async function tabIdOf(rig: Rig, page: Page): Promise<number> {
  return bg<number>(rig, `const tabs = await chrome.tabs.query({}); return tabs.find((x) => x.url === arg)?.id ?? -1;`, page.url());
}

/** The popup page, opened in a tab and aimed at another tab (test builds only). */
export async function popupFor(rig: Rig, page: Page): Promise<Page> {
  const id = await tabIdOf(rig, page);
  const p = await rig.ctx.newPage();
  await p.goto(`chrome-extension://${rig.extId}/popup.html?tab=${id}`);
  return p;
}

/** Runs with the extension's privileges, in one of its own pages. */
export async function bg<T>(rig: Rig, fnBody: string, arg?: unknown): Promise<T> {
  const page = await rig.ctx.newPage();
  try {
    await page.goto(`chrome-extension://${rig.extId}/test.html`);
    return await page.evaluate(new Function("arg", `return (async () => { ${fnBody} })()`) as (a: unknown) => Promise<T>, arg);
  } finally {
    await page.close();
  }
}

export async function unlockExt(rig: Rig) {
  const p = await rig.ctx.newPage();
  await p.goto(`chrome-extension://${rig.extId}/popup.html`);
  await p.getByLabel("Vault password").fill(MASTER);
  await p.getByRole("button", { name: "Unlock" }).click();
  await expect(p.getByLabel("Search your vault")).toBeVisible({ timeout: 60_000 });
  await p.close();
}

export async function lockExt(rig: Rig) {
  const p = await rig.ctx.newPage();
  await p.goto(`chrome-extension://${rig.extId}/popup.html`);
  await p.getByRole("button", { name: "Lock" }).click();
  await p.close();
}

export async function addItem(rig: Rig, fields: { title: string; url: string; username: string; password: string }) {
  const p = await rig.ctx.newPage();
  await p.goto(`chrome-extension://${rig.extId}/popup.html`);
  await p.evaluate(async (f) => {
    await chrome.runtime.sendMessage({ t: "addLogin", title: f.title, url: f.url, username: f.username, password: f.password });
  }, fields);
  await p.close();
}

/** A test-only hook in the background. See handleTest in background.ts. */
export async function testHook<T>(rig: Rig, op: string, args: Record<string, unknown> = {}): Promise<T> {
  return bg<T>(rig, `const r = await chrome.runtime.sendMessage({ t: "test", ...arg }); if (!r?.ok) throw new Error(r?.error ?? "no answer"); return r.r;`, { op, ...args });
}

/** What's on the clipboard, read in one of the extension's pages. Test builds have
 *  clipboardRead on Chromium. */
export async function readClipboard(rig: Rig): Promise<string> {
  const page = await rig.ctx.newPage();
  try {
    await page.goto(`chrome-extension://${rig.extId}/test.html`);
    await page.bringToFront();
    return await page.evaluate(() => {
      let text = "";
      document.addEventListener("paste", (e) => {
        text = e.clipboardData?.getData("text/plain") ?? "";
        e.preventDefault();
      });
      const box = document.createElement("textarea");
      document.body.appendChild(box);
      box.focus();
      document.execCommand("paste");
      return text;
    });
  } finally {
    await page.close();
  }
}

export async function writeClipboard(rig: Rig, text: string): Promise<void> {
  const r = await testHook<{ ok: boolean }>(rig, "clipWrite", { text });
  if (!r.ok) throw new Error("Couldn't write the clipboard");
}

/** Asks for the menu on the box that has focus: it never opens by itself (D184). The down arrow
 *  does what a press on the mark does, once the box has been recognised. */
export async function askMenu(page: Page) {
  for (let i = 0; i < 40 && !menuFrame(page); i++) {
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(250);
  }
}

export function menuFrame(page: Page): Frame | undefined {
  return page.frames().find((f) => f.url().includes("/menu.html"));
}

/** The passkey PIN every test vault ends up with (D86). */
export const PASSKEY_PIN = "482913";

/** Types the passkey PIN in our passkey window. The first time, there's a box to type it again. */
export async function typePasskeyPin(prompt: Page, pin = PASSKEY_PIN) {
  await prompt.locator("#pin").waitFor({ timeout: 15_000 });
  await prompt.locator("#pin").fill(pin);
  if (await prompt.locator("#pin-again").count()) await prompt.locator("#pin-again").fill(pin);
}

/** Signs in from our passkey window: picks the passkey if there's a choice, types the PIN, presses Sign in. */
export async function signInWithPin(prompt: Page, who?: RegExp | string, pin = PASSKEY_PIN) {
  await prompt.locator("#pin").waitFor({ timeout: 15_000 });
  if (who !== undefined && (await prompt.getByRole("radio").count())) await prompt.getByRole("radio", { name: who }).first().check();
  await typePasskeyPin(prompt, pin);
  await prompt.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** Saves from our passkey window: types the PIN, then presses the button named. */
export async function saveWithPin(prompt: Page, buttonName = "Save as a new item", pin = PASSKEY_PIN) {
  await typePasskeyPin(prompt, pin);
  await prompt.getByRole("button", { name: buttonName }).click();
}

export const siteA = (path_: string) => `http://localhost:${PORT_A}/${path_}`;
export const siteB = (path_: string) => `http://localhost:${PORT_B}/${path_}`;

/**
 * Makes the browser's own passkey request stay open on this page, as it does for a person
 * (their browser shows its passkey dialog and waits). A browser driven by tests has no dialog
 * and refuses the request at once (Chrome 157), which takes any offer down with it. This gives
 * the page a stand-in authenticator that holds a passkey with the same id and never answers:
 * its key is its own, so nothing it signed could pass for ours.
 */
export async function holdBrowserPasskey(rig: Rig, page: Page, rpId: string, credentialId: string): Promise<void> {
  const cdp = await rig.ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: false },
  });
  const { generateKeyPairSync } = await import("node:crypto");
  const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
  await cdp.send("WebAuthn.addCredential", {
    authenticatorId,
    credential: { credentialId: Buffer.from(credentialId, "base64url").toString("base64"), isResidentCredential: true, rpId, privateKey: key.toString("base64"), userHandle: Buffer.from("browser").toString("base64"), signCount: 0 },
  });
}

/** Any of the vault's own screens, once it's open. */
export const inVault = (page: Page) => page.getByRole("tablist", { name: "Passwords" }).or(page.getByRole("navigation", { name: "Passwords", exact: true })).or(page.getByTestId("wallet"));

/** A new device asks for the vault password alone when the server has its locked copy. This goes
 *  past that, in with the sheet, and ends with a locked vault: set-up leaves it open, since the
 *  password was only just typed, and these tests start from a locked one. */
export async function joinWithSheet(page: Page, secret: string): Promise<void> {
  await otherWaysIn(page, "Use my recovery sheet");
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Secret Key").fill(secret);
  await sheet.getByLabel("Vault password").fill(MASTER);
  await sheet.getByRole("button", { name: "Open", exact: true }).click();
  await opened(page, 60_000);
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(page.getByText("Passwords is locked")).toBeVisible({ timeout: 30_000 });
}
