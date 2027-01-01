import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { type Browser, type Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { BACKEND, BASE_URL, E2E_ROOT } from "../lib/stack";

/** The brief at the top of Today, the whole way: a made-up person with a made-up
 *  day (seed/brief_day.py), the one button, and the fake model wording it. */

function day(which: string): { refresh: string; asked?: number; off?: string | null } {
  const input = fs.readFileSync(path.join(E2E_ROOT, "seed", "brief_day.py"), "utf8");
  const out = execFileSync("docker", ["exec", "-i", BACKEND, "python", "-", which], { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  const line = out.split(/\r?\n/).find((l) => l.startsWith("BRIEF "));
  return line ? JSON.parse(line.slice(6)) : { refresh: "" };
}

async function today(browser: Browser, which: string, more: Parameters<Browser["newContext"]>[0] = {}): Promise<Page> {
  const { refresh } = day(which);
  const context = await browser.newContext({
    ...more,
    storageState: {
      cookies: [{ name: "promptly_refresh", value: refresh, domain: new URL(BASE_URL).hostname, path: "/api/auth", expires: Date.now() / 1000 + 3600, httpOnly: true, secure: true, sameSite: "Strict" }],
      origins: [],
    },
  });
  await context.route("**/version.json*", (r) => r.abort());
  const page = await context.newPage();
  await page.goto("/today");
  await expect(page.getByTestId("today-brief")).toBeVisible({ timeout: 20_000 });
  return page;
}

const words = async (page: Page) => (await page.getByTestId("today-brief").innerText()).replace(/\s+/g, " ").trim();

test.afterAll(() => day("remove"));

test("says what matters, each thing opens, and Not now is for good", async ({ browser }) => {
  const page = await today(browser, "clash");
  await expect(page.getByRole("heading", { name: "Good morning, Ann." })).toBeVisible();
  expect(await words(page)).toMatch(
    /^Dentist and Call with Sam overlap at 11:15\. Besides that, Standup at 9, School pick-up at 3 and Book club at 7:30 pm\. Leave by 10:30 for Dentist\. Kate Lin asked you something on \w+ and hasn't heard back\. Renew the rego was due yesterday\.$/,
  );
  // What the brief says isn't said again right under it.
  await expect(page.getByRole("region", { name: "Needs you" }).getByText(/overdue/i)).toHaveCount(0);

  const reply = page.getByRole("button", { name: "Reply to Kate Lin" });
  await expect(reply).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(reply).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("today-brief")).toBeVisible();
  await expect(reply).toHaveCount(0);

  await page.getByTestId("today-brief").getByRole("link", { name: "Dentist" }).first().click();
  await expect(page).toHaveURL(/\/calendar\?event=/);
  await page.context().close();
});

test("one tap adds a reminder, and another takes it back", async ({ browser }) => {
  const page = await today(browser, "present", { viewport: { width: 390, height: 844 } });
  expect(await words(page)).toMatch(/^Just Dentist at 10 (today|this \w+)\. Kate Lin's birthday is on \w+\. There's no present on your list yet\.$/);
  const remind = page.getByRole("button", { name: "Remind me to get one" });
  await remind.click();
  await expect(page.getByText("Added to Tasks.")).toBeVisible();
  await expect(remind).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(remind).toBeVisible();
  await page.context().close();
});

async function turnOn(page: Page) {
  await page.getByRole("button", { name: "Customise" }).first().click();
  await page.getByRole("button", { name: "How your day is written" }).click();
  const sheet = page.getByRole("dialog", { name: "How your day is written" });
  await sheet.getByRole("button", { name: "Turn on" }).click();
  await expect(sheet).toHaveCount(0);
  await page.getByRole("button", { name: "Done" }).first().click();
}

test("a model words it when asked to, and isn't believed when it's wrong", async ({ browser }) => {
  let page = await today(browser, "said");
  const own = "Dentist at 10, then Call with Sam at 2. Call the bank is due today.";
  expect(await words(page)).toBe(own);
  await turnOn(page);
  await expect(page.getByTestId("today-brief")).toHaveText(`You have ${own}`, { timeout: 20_000 });
  await page.reload();
  await expect(page.getByTestId("today-brief")).toHaveText(`You have ${own}`);
  expect(day("asked")).toEqual({ asked: 1, off: null });
  await page.context().close();

  page = await today(browser, "lie");
  const before = await words(page);
  await turnOn(page);
  // It answers "at 5" to everything. Its words never show.
  await expect.poll(() => day("asked").asked, { timeout: 20_000 }).toBe(1);
  await page.waitForTimeout(5000);
  expect(day("asked")).toEqual({ asked: 1, off: "a name, time or amount is missing" });
  await page.reload();
  await expect(page.getByTestId("today-brief")).toHaveAttribute("data-by", "rules");
  expect(await words(page)).toBe(before);
  await page.context().close();
});
