// Joining Promptly with an invite, for the specs about a new person.
import type { Browser, Locator, Page } from "@playwright/test";

import { expect, ready, stamp } from "../fixtures";

export const ANDROID =
  "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";

export async function invite(admin: Page, name: string, kind = "An adult", more?: (form: Locator) => Promise<void>): Promise<string> {
  await admin.goto("/settings/server/people");
  await ready(admin);
  await admin.getByRole("button", { name: "Invite", exact: true }).click();
  const form = admin.getByRole("dialog");
  await form.getByLabel("Their name").fill(name);
  await form.getByRole("radio", { name: kind }).click();
  await more?.(form);
  await form.getByRole("button", { name: "Make the invite" }).click();
  const url = await admin.getByTestId("invite-url").inputValue();
  expect(url).toMatch(/\/join#[a-z0-9]{26}$/);
  await expect(admin.getByRole("img", { name: `Code for ${name} to scan` })).toBeVisible();
  await admin.getByRole("button", { name: "Done" }).click();
  return url;
}

export async function phone(browser: Browser): Promise<Page> {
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

/** The made-up password everybody here joins with. */
export const PASSWORD = `Tangerine-${stamp}-7`;

export const screen = (page: Page, id: string) => page.locator(`[data-testid="join-screen"][data-screen="${id}"]`);

export async function join(page: Page, url: string, name: string) {
  await page.goto(url);
  await expect(page.getByRole("heading", { name: `Hi ${name}` })).toBeVisible();
  // The secret is out of the address before anything else happens.
  expect(page.url()).toMatch(/\/join$/);
  await page.getByRole("button", { name: "Come in" }).click();
  await expect(page.getByText(`You’ll sign in as ${name}`)).toBeVisible();
  const go = page.getByRole("button", { name: "That’s it" });
  await expect(go).toBeDisabled();
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await go.click();
  await expect(screen(page, "picture")).toBeVisible({ timeout: 30_000 });
}

/** From the first page of the setup to Today, with everything passed over. */
export async function skipSetup(page: Page) {
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page).toHaveURL(/\/today$/, { timeout: 30_000 });
  await ready(page);
}
