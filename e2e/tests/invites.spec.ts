import type { Browser, Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";

/** "Invite Sam": a link made on a computer, joined with on a phone, the setup
 *  one page at a time (done, skipped, finished later), what's left on Today,
 *  the same link a second time, and a computer handing over to the phone. */

const ANDROID =
  "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";

async function invite(admin: Page, name: string, kind = "An adult"): Promise<string> {
  await admin.goto("/settings/server/people");
  await ready(admin);
  await admin.getByRole("button", { name: "Invite", exact: true }).click();
  const form = admin.getByRole("dialog");
  await form.getByLabel("Their name").fill(name);
  await form.getByRole("radio", { name: kind }).click();
  await form.getByRole("button", { name: "Make the invite" }).click();
  const url = await admin.getByTestId("invite-url").inputValue();
  expect(url).toMatch(/\/join#[a-z0-9]{26}$/);
  await expect(admin.getByRole("img", { name: `Code for ${name} to scan` })).toBeVisible();
  await admin.getByRole("button", { name: "Done" }).click();
  return url;
}

async function phone(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    userAgent: ANDROID,
    locale: "en-AU",
    timezoneId: "Australia/Brisbane",
  });
  return ctx.newPage();
}

const screen = (page: Page, id: string) => page.locator(`[data-testid="join-screen"][data-screen="${id}"]`);

async function join(page: Page, url: string, name: string) {
  await page.goto(url);
  await expect(page.getByRole("heading", { name: `Hi ${name}` })).toBeVisible();
  // The secret is out of the address before anything else happens.
  expect(page.url()).toMatch(/\/join$/);
  await page.getByRole("button", { name: "Come in" }).click();
  await expect(page.getByText(`You’ll sign in as ${name}`)).toBeVisible();
  const go = page.getByRole("button", { name: "That’s it" });
  await expect(go).toBeDisabled();
  await page.getByLabel("Password", { exact: true }).fill(`Tangerine-${stamp}-7`);
  await go.click();
  await expect(screen(page, "picture")).toBeVisible({ timeout: 30_000 });
}

test("an invite, from the link to a phone that's set up", async ({ dana: admin, browser }) => {
  test.setTimeout(240_000);
  const name = `Sam${stamp}`;
  const url = await invite(admin, name);
  const row = admin.getByTestId("invite-row").filter({ hasText: name });
  await expect(row).toHaveAttribute("data-state", "waiting");

  const page = await phone(browser);
  await join(page, url, name);
  await page.getByRole("button", { name: "Not now" }).click();

  // The app is put off, and photo backup with it (it's the app that does it).
  await expect(screen(page, "app")).toBeVisible();
  await page.getByRole("button", { name: "Later", exact: true }).click();
  await expect(page.getByTestId("join-screen")).toHaveAttribute("data-screen", /^notifications/);

  // The phone drops the page: it carries on where it was.
  await page.goto("/");
  await expect(page).toHaveURL(/\/welcome$/, { timeout: 30_000 });
  await expect(page.getByTestId("join-screen")).toHaveAttribute("data-screen", /^notifications/);
  await page.getByRole("button", { name: /^(Later|Next)$/ }).click();
  await expect(screen(page, "passwords")).toBeVisible();
  await page.getByRole("button", { name: "Later", exact: true }).click();
  await expect(screen(page, "calendar")).toBeVisible();
  await page.getByRole("button", { name: "Looks good" }).click();
  await expect(screen(page, "hi")).toBeVisible();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(screen(page, "end")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Go to Promptly" }).click();

  // What's left is one card on Today.
  await expect(page).toHaveURL(/\/today$/);
  const card = page.getByTestId("today-joining-card");
  await expect(card).toContainText("the app, your photos, notifications and your passwords");
  await card.getByRole("link").click();
  await expect(screen(page, "app")).toBeVisible();
  await page.getByRole("button", { name: "Finish later" }).click();
  await card.getByRole("button", { name: "Don't show this again" }).click();
  await expect(card).toHaveCount(0);

  // The admin sees that they joined and which steps are done.
  await admin.reload();
  await expect(row).toHaveAttribute("data-state", "joined");
  await expect(row).toContainText("Still to do: the app, photos, notifications, passwords");

  // A second go at the same link, from another phone.
  const other = await phone(browser);
  await other.goto(url);
  await expect(other.getByRole("heading", { name: "This link doesn’t work any more" })).toBeVisible();
  await other.context().close();
  await page.context().close();
});

test("a child joins on a computer and carries on with a phone", async ({ dana: admin, browser }) => {
  test.setTimeout(180_000);
  const name = `Kim${stamp}`;
  const url = await invite(admin, name, "A child");

  const ctx = await browser.newContext();
  const computer = await ctx.newPage();
  const codes: string[] = [];
  computer.on("response", async (r) => {
    if (r.url().endsWith("/api/join/phone/start") && r.ok()) codes.push((await r.json()).code);
  });
  await join(computer, url, name);
  await computer.getByRole("button", { name: "Not now" }).click();
  await expect(screen(computer, "phone")).toBeVisible();
  await expect(computer.getByRole("img", { name: "Code to scan with your phone" })).toBeVisible();

  const mobile = await phone(browser);
  await mobile.goto(`/join#phone.${codes[codes.length - 1]}`);
  await expect(mobile).toHaveURL(/\/welcome$/, { timeout: 30_000 });
  await expect(screen(mobile, "app")).toBeVisible();
  await expect(screen(computer, "phone-used")).toBeVisible({ timeout: 15_000 });

  // No password vault for a child to look after, and nothing an admin would see.
  await mobile.getByRole("button", { name: "Finish later" }).click();
  await expect(mobile.getByTestId("today-joining-card")).toContainText(
    "the app, your photos, notifications, your calendar and saying hi"
  );
  await mobile.context().close();
  await ctx.close();
});
