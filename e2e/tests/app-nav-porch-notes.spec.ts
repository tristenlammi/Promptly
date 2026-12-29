// Porch and Notes follow the app-navigation rule (app-nav.spec.ts): opened
// from inside Promptly they keep Promptly's navigation; only their own
// installed app goes bare (lib/appLaunch.ts: isOwnAppWindow).
//
// "Installed" is simulated as in app-nav.spec.ts: the window reports
// display-mode standalone, and an app's own launch opens its manifest's
// start_url (``?source=pwa``).
import type { Browser, BrowserContext, Page } from "@playwright/test";

import { storageStateFile } from "../lib/stack";
import { allApps, dock, expect, ready, test } from "../fixtures";

const PHONE = { width: 375, height: 812 };

const STANDALONE = `(() => {
  const real = window.matchMedia.bind(window);
  window.matchMedia = (q) => {
    if (!/display-mode:\\s*standalone/.test(q)) return real(q);
    return { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return false; } };
  };
})();`;

async function aliceWindow(browser: Browser, opts: { installed?: boolean; phone?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    storageState: storageStateFile("alice"),
    ...(opts.phone ? { viewport: PHONE, isMobile: true, hasTouch: true } : {}),
  });
  await ctx.route("**/version.json*", (r) => r.abort());
  if (opts.installed) await ctx.addInitScript(STANDALONE);
  return { ctx, page: await ctx.newPage() };
}

/** Porch's first-run welcome is a sheet over the page: mark it seen, as
 *  porch.spec.ts does, so these checks don't depend on the spec order. */
async function porchWelcomed(browser: Browser) {
  const { ctx, page } = await aliceWindow(browser);
  const seen = page.waitForResponse((r) => !!r.request().headers()["authorization"] && r.url().includes("/api/") && r.ok());
  await page.goto("/files");
  await ready(page);
  const headers = { Authorization: (await seen).request().headers()["authorization"] };
  expect((await page.request.get("/api/porch/bootstrap", { headers })).ok()).toBe(true);
  expect((await page.request.patch("/api/porch/me/profile", { headers, data: { welcomed: true } })).ok()).toBe(true);
  await ctx.close();
}

async function expectPromptlyNav(page: Page) {
  await expect(dock(page)).toBeVisible({ timeout: 20_000 });
}

async function expectNoPromptlyNav(page: Page) {
  await page.waitForTimeout(1500);
  await expect(dock(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Back to the board" })).toHaveCount(0);
  await expect(page.getByText("Back to Promptly")).toHaveCount(0);
}

/** All apps goes anywhere, and the top of the page goes to the board. */
async function goesElsewhere(page: Page) {
  await expectPromptlyNav(page);
  await expect(page.getByRole("button", { name: "Back to the board" }).first()).toBeVisible();
  await (await allApps(page)).getByRole("link", { name: "Files", exact: true }).click();
  await expect(page).toHaveURL(/\/files$/);
}

/** Notes on a phone has its own line at the bottom, in the dock's place: the
 *  top of the page goes to the board. */
async function goesToTheBoard(page: Page) {
  await expect(page.getByRole("textbox", { name: "Write anything" })).toBeVisible({ timeout: 20_000 });
  await expect(dock(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Back to the board" }).first().click();
  await expectPromptlyNav(page);
}

test.describe("app navigation: Porch and Notes", () => {
  test.describe.configure({ timeout: 180_000 });
  test.beforeAll(async ({ browser }) => {
    await porchWelcomed(browser);
  });

  for (const app of [
    { path: "/porch/", start: "/porch/?source=pwa", seen: /Feed|Porch/ },
    { path: "/notes", start: "/notes/?source=pwa", seen: /Notes/ },
  ]) {
    test(`${app.path} keeps Promptly's navigation on a big screen, and not as its own installed app`, async ({ browser }) => {
      const tab = await aliceWindow(browser);
      await tab.page.goto(app.path);
      await expectPromptlyNav(tab.page);
      await tab.ctx.close();

      // The installed Promptly window, opened at the app's address.
      const main = await aliceWindow(browser, { installed: true });
      await main.page.goto("/chat");
      await ready(main.page);
      await main.page.goto(app.path);
      await expectPromptlyNav(main.page);
      await main.ctx.close();

      const own = await aliceWindow(browser, { installed: true });
      await own.page.goto(app.start);
      await expect(own.page.getByText(app.seen).first()).toBeVisible({ timeout: 30_000 });
      await expectNoPromptlyNav(own.page);
      await own.ctx.close();
    });

    test(`phone: ${app.path} has Promptly's bar; its installed app doesn't`, async ({ browser }) => {
      // A phone browser tab, and the installed Promptly window on a phone.
      for (const installed of [false, true]) {
        const phone = await aliceWindow(browser, { phone: true, installed });
        if (installed) {
          await phone.page.goto("/chat");
          await ready(phone.page);
        }
        await phone.page.goto(app.path);
        await (app.path === "/notes" ? goesToTheBoard : goesElsewhere)(phone.page);
        await phone.ctx.close();
      }

      const own = await aliceWindow(browser, { phone: true, installed: true });
      await own.page.goto(app.start);
      await expect(own.page.getByText(app.seen).first()).toBeVisible({ timeout: 30_000 });
      await expectNoPromptlyNav(own.page);
      await own.ctx.close();
    });
  }

  test("phone: every top-level Porch page has Promptly's bar, and no Back to Promptly link", async ({ browser }) => {
    const { ctx, page } = await aliceWindow(browser, { phone: true });
    await page.goto("/porch/");
    const bar = page.getByRole("navigation", { name: "Porch" });
    await expect(bar).toBeVisible({ timeout: 30_000 });
    await expectPromptlyNav(page);
    for (const [label, heading] of [["Groups", "Groups"], ["Activity", "Activity"], ["Profile", "Your profile"]]) {
      await bar.getByRole("link", { name: label }).click();
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      await expectPromptlyNav(page);
    }
    await expect(page.getByText("Back to Promptly")).toHaveCount(0);
    await ctx.close();
  });
});
