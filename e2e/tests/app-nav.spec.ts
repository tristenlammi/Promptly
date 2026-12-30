// Every app opened from inside Promptly keeps Promptly's dock; only an
// app running as its own installed app goes bare (lib/appLaunch.ts).
//
// "Installed" is simulated: the window reports display-mode standalone (as
// both the installed Promptly window and an installed app's window do), and
// an app's own launch opens its manifest's start_url (``?source=pwa``).
import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import type { Browser, BrowserContext, Page } from "@playwright/test";

import { BACKEND, BASE_URL, storageStateFile } from "../lib/stack";
import { allApps, dock, expect, ready, test } from "../fixtures";

const PHONE = { width: 375, height: 812 };

const STANDALONE = `(() => {
  const real = window.matchMedia.bind(window);
  window.matchMedia = (q) => {
    if (!/display-mode:\\s*standalone/.test(q)) return real(q);
    return { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return false; } };
  };
})();`;

/** Alice in a new window: a browser tab, or an installed app's window. */
async function aliceWindow(browser: Browser, opts: { installed?: boolean; phone?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    storageState: storageStateFile("alice"),
    ...(opts.phone ? { viewport: PHONE, isMobile: true, hasTouch: true } : {}),
  });
  await ctx.route("**/version.json*", (r) => r.abort());
  if (opts.installed) await ctx.addInitScript(STANDALONE);
  return { ctx, page: await ctx.newPage() };
}

/** Promptly's frame is around the page: its dock, and the way back to the board. */
async function expectDock(page: Page) {
  await expect(dock(page)).toBeVisible({ timeout: 20_000 });
}

async function expectNoDock(page: Page) {
  await page.waitForTimeout(1500);
  await expect(dock(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Back to the board" })).toHaveCount(0);
}

/** A user with no vault yet, signed in by a minted refresh cookie (the
 *  vault's setup has to run for its phone header to show). */
function freshUser(): { refresh: string } {
  const script = `
import asyncio, json, secrets, uuid
import app.db_models
from app.auth.models import User
from app.auth.utils import create_refresh_token, hash_password
from app.database import SessionLocal

async def main():
    async with SessionLocal() as db:
        s = uuid.uuid4().hex[:10]
        u = User(email=f"appnav-{s}@example.com", username=f"appnav{s}", password_hash=hash_password("E2e-" + secrets.token_urlsafe(16) + "!9"), role="user")
        db.add(u)
        await db.flush()
        out = {"refresh": create_refresh_token(u.id, token_version=u.token_version)}
        await db.commit()
    print("APPNAV " + json.dumps(out))

asyncio.run(main())
`;
  const out = execFileSync("docker", ["exec", "-i", BACKEND, "python", "-"], { input: script, encoding: "utf8" });
  const line = out.split(/\r?\n/).find((l) => l.startsWith("APPNAV "));
  if (!line) throw new Error(out);
  return JSON.parse(line.slice("APPNAV ".length));
}

async function freshWindow(browser: Browser, opts: { phone?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const { refresh } = freshUser();
  const host = new URL(BASE_URL).hostname;
  const ctx = await browser.newContext({
    storageState: {
      cookies: [{ name: "promptly_refresh", value: refresh, domain: host, path: "/api/auth", expires: Math.floor(Date.now() / 1000) + 86400, httpOnly: true, secure: false, sameSite: "Strict" }],
      origins: [],
    },
    ...(opts.phone ? { viewport: PHONE, isMobile: true, hasTouch: true } : {}),
  });
  return { ctx, page: await ctx.newPage() };
}

const MASTER = "correct horse battery staple 7!";

/** The vault's own places are there: as tabs or as a bar, whichever the width asks for. */
const places = (page: Page) => page.getByRole("tablist", { name: "Passwords" }).or(page.getByRole("navigation", { name: "Passwords", exact: true })).first();

async function makeVault(page: Page) {
  await page.goto("/passwords");
  await page.getByText("I understand").click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("New vault password").fill(MASTER);
  await page.getByLabel("Type it again").fill(MASTER);
  await page.getByRole("button", { name: "Make my vault" }).click();
  const key = page.getByTestId("secret-key");
  await expect(key).toBeVisible({ timeout: 60_000 });
  const secret = (await key.textContent())!.trim();
  await page.getByRole("button", { name: "Save my recovery sheet" }).click();
  await page.getByRole("button", { name: "It's somewhere safe" }).click();
  await page.getByLabel("Last group of your Secret Key").fill(secret.slice(secret.lastIndexOf("-") + 1));
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Open my vault" }).click();
  await expect(places(page)).toBeVisible({ timeout: 30_000 });
}

/** WCAG A/AA problems, less the known accent-button contrast (the same
 *  exception photos-a11y.spec.ts makes) and the avatar's initials: white on
 *  everyone's avatar colour (UserAvatar's palette), some under 4.5:1, and
 *  decoration beside "You". */
async function axe(page: Page, what: string): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const accent = (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent"))).trim().toLowerCase();
  return violations
    .map((v) =>
      v.id === "color-contrast"
        ? {
            ...v,
            nodes: v.nodes.filter(
              (n) => !n.any.some((c) => c.message.toLowerCase().includes(`background color: ${accent}`)) && !n.html.includes("data-avatar"),
            ),
          }
        : v,
    )
    .filter((v) => v.nodes.length)
    .map((v) => `${what}: ${v.id} (${v.impact}) — ${v.help} — ${v.nodes.slice(0, 3).map((n) => `${n.target.join(" ")} ${n.html.slice(0, 120)} ${n.any.map((c) => c.message).join("; ")}`).join(" | ")}`);
}

test.describe("app navigation", () => {
  test.describe.configure({ timeout: 180_000 });

  test("Passwords opened from Promptly has Promptly's dock, drawn by itself", async ({ alice: page }) => {
    // The way Promptly opens it: a full page load into the vault's own document.
    await page.goto("/passwords");
    const bar = dock(page);
    await expect(bar).toBeVisible({ timeout: 30_000 });
    await expect(bar.getByRole("link", { name: "Board", exact: true })).toHaveAttribute("href", "/today");
    await expect(bar.getByRole("link", { name: "Passwords", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(bar.getByRole("link", { name: "Chats", exact: true })).toHaveAttribute("href", "/chat");
    await expect(bar.getByRole("link", { name: /^You/ })).toHaveAttribute("href", "/settings");
    // Never covered by the dock: the page ends above it, once it has come in.
    await expect.poll(async () => {
      const sheet = (await page.locator(".fr-page").boundingBox())!;
      return sheet.y + sheet.height - (await bar.boundingBox())!.y;
    }).toBeLessThanOrEqual(0);

    // The box is Promptly's own, and opens there.
    await bar.getByRole("link", { name: "Ask or find anything" }).click();
    await expect(page.getByRole("dialog", { name: "Ask or find anything" })).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/today$/);

    // So are all apps.
    await page.goto("/passwords");
    await dock(page).getByRole("link", { name: /^All apps/ }).click();
    const apps = page.getByRole("dialog", { name: "All apps" });
    await expect(apps).toBeVisible({ timeout: 20_000 });
    await apps.getByRole("link", { name: "Files", exact: true }).click();
    await expect(page).toHaveURL(/\/files$/);
    await ready(page);
  });

  test("…in the installed Promptly window too, and not as the installed Passwords app", async ({ browser }) => {
    // The installed Promptly window: launched at "/", then Passwords opened in it.
    const main = await aliceWindow(browser, { installed: true });
    await main.page.goto("/");
    await ready(main.page);
    await main.page.goto("/passwords");
    await expect(dock(main.page)).toBeVisible({ timeout: 30_000 });
    await main.ctx.close();

    // The installed Passwords app: its start_url, then a reload in that window.
    const own = await aliceWindow(browser, { installed: true });
    await own.page.goto("/passwords/?source=pwa");
    await expect(own.page.locator("#root")).not.toBeEmpty({ timeout: 30_000 });
    await own.page.waitForTimeout(1500);
    await expect(dock(own.page)).toHaveCount(0);
    await own.page.goto("/passwords/");
    await own.page.waitForTimeout(1500);
    await expect(dock(own.page)).toHaveCount(0);
    // Leaving its scope for a Promptly page brings Promptly's navigation.
    await own.page.goto("/files");
    await expectDock(own.page);
    await own.ctx.close();

    // A copied start URL in a browser tab is still a tab.
    const tab = await aliceWindow(browser);
    await tab.page.goto("/passwords/?source=pwa");
    await expect(dock(tab.page)).toBeVisible({ timeout: 30_000 });
    await tab.ctx.close();
  });

  for (const app of [
    { path: "/rooms", start: "/rooms/?source=pwa", seen: /Rooms|Messages/ },
    { path: "/mail", start: "/mail/?source=pwa", seen: /mail/i },
    { path: "/calendar", start: "/calendar/?source=pwa", seen: /Calendar|Today/ },
    { path: "/photos/", start: "/photos/?source=pwa", seen: /Photos/ },
  ]) {
    test(`${app.path} keeps Promptly's navigation inside Promptly, and not as its own installed app`, async ({ browser }) => {
      const tab = await aliceWindow(browser);
      await tab.page.goto(app.path);
      await expectDock(tab.page);
      await tab.ctx.close();

      // The installed Promptly window, opened at the app's address (as a
      // notification or a link does) — still Promptly.
      const main = await aliceWindow(browser, { installed: true });
      await main.page.goto("/chat");
      await ready(main.page);
      await main.page.goto(app.path);
      await expectDock(main.page);
      await main.ctx.close();

      const own = await aliceWindow(browser, { installed: true });
      await own.page.goto(app.start);
      await expect(own.page.getByText(app.seen).first()).toBeVisible({ timeout: 30_000 });
      await expectNoDock(own.page);
      await own.ctx.close();
    });
  }

  // The added apps' icons on Android open a fixed address, which becomes the
  // person's own file; an installed one starts at that file.
  for (const kinds of [
    ["workout", "health", "meals", "mealplan"],
    ["budget", "habits", "tasks", "journal"],
    ["contacts", "flashcards", "boardgames", "trip"],
  ]) {
    test(`phone: ${kinds.join(", ")} open from their own icon, with nothing around them`, async ({ browser }) => {
      for (const kind of kinds) {
        const own = await aliceWindow(browser, { phone: true });
        const file = own.page.waitForResponse((r) => /\/api\/items\/[0-9a-f-]{36}\?/.test(r.url()) && r.request().method() === "GET", { timeout: 30_000 });
        await own.page.goto(`/app/open/${kind}?source=android`);
        expect((await file).status(), kind).toBe(200);
        await expect(own.page, kind).toHaveURL(/\/app\/[0-9a-f-]{36}\//);
        await expect(own.page.getByRole("heading", { level: 1 }).first(), kind).toBeVisible({ timeout: 30_000 });
        await expect(own.page.getByText("This couldn't be opened"), kind).toHaveCount(0);
        await expect(dock(own.page), kind).toHaveCount(0);
        const path = new URL(own.page.url()).pathname;
        await own.ctx.close();
        if (kind !== kinds[0]) continue;

        const installed = await aliceWindow(browser, { phone: true, installed: true });
        await installed.page.goto(`${path}?source=pwa`);
        await expect(installed.page.getByRole("heading", { level: 1 }).first(), kind).toBeVisible({ timeout: 30_000 });
        await expectNoDock(installed.page);
        await installed.ctx.close();
      }
    });
  }

  test("phone: Rooms and Maps have the bar with all apps, Mail its own with the way back; their installed apps don't", async ({ browser }) => {
    const phone = await aliceWindow(browser, { phone: true, installed: true });
    for (const path of ["/rooms", "/maps"]) {
      await phone.page.goto(path);
      await expectDock(phone.page);
      await (await allApps(phone.page)).getByRole("link", { name: "Files", exact: true }).click();
      await expect(phone.page).toHaveURL(/\/files$/);
    }
    // Mail has one bar, its own, and the way back to the board is at the top.
    await phone.page.goto("/mail");
    await expect(phone.page.getByRole("button", { name: "Back to the board" }).first()).toBeVisible({ timeout: 30_000 });
    await expect(dock(phone.page)).toHaveCount(0);
    await phone.page.getByRole("button", { name: "Back to the board" }).first().click();
    await expect(phone.page).toHaveURL(/\/today$/);
    await expectDock(phone.page);
    await phone.ctx.close();

    for (const start of ["/rooms/?source=pwa", "/mail/?source=pwa"]) {
      const own = await aliceWindow(browser, { phone: true, installed: true });
      await own.page.goto(start);
      await expect(own.page.locator("#root")).not.toBeEmpty({ timeout: 30_000 });
      await expectNoDock(own.page);
      await own.ctx.close();
    }
  });

  test("the vault's dock on a phone and a big screen, with no accessibility problems", async ({ browser }) => {
    const { ctx, page } = await freshWindow(browser, { phone: true });
    await makeVault(page);
    // The vault's own phone header: the way back, and the lock.
    const header = page.locator("header").filter({ has: page.getByRole("button", { name: "Lock", exact: true }) });
    await expect(header.getByRole("link", { name: "Back to the board" })).toHaveAttribute("href", "/today");
    await expect(dock(page)).toBeVisible();
    const bad: string[] = [...(await axe(page, "phone"))];

    // Lock still works, and the way back stays on the unlock screen.
    await page.getByRole("button", { name: "Lock", exact: true }).click();
    await expect(page.getByLabel("Vault password")).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to the board" })).toBeVisible();
    await expect(dock(page)).toBeVisible();

    // A big screen: the vault's own list of places, and the dock under it, in light and dark.
    await page.setViewportSize({ width: 1366, height: 860 });
    await page.getByLabel("Vault password").fill(MASTER);
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect(places(page)).toBeVisible({ timeout: 30_000 });
    await expect(dock(page)).toBeVisible();
    bad.push(...(await axe(page, "desktop")));
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.waitForTimeout(800); // let the buttons' colour transitions finish
    bad.push(...(await axe(page, "desktop, dark")));
    expect(bad).toEqual([]);
    await ctx.close();
  });
});
