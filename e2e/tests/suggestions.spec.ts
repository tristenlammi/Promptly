import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { expect, test } from "../fixtures";
import { BACKEND, E2E_ROOT } from "../lib/stack";

/** Suggestions on Today, the whole way: made-up email, the fake model, the mail
 *  worker, and the one button. */

function mailbox(...args: string[]) {
  execFileSync("docker", ["exec", "-i", BACKEND, "python", "-", ...args], { input: fs.readFileSync(path.join(E2E_ROOT, "seed", "suggestions_mail.py"), "utf8"), stdio: ["pipe", "ignore", "pipe"] });
}

test.beforeAll(() => mailbox());
test.afterAll(() => mailbox("remove"));

test("offered once, turned on with a model, added with one button, undone with another", async ({ alice: page }) => {
  test.setTimeout(150_000);
  await page.goto("/today");
  const strip = page.getByRole("region", { name: "Suggestions" });
  await expect(strip.getByText("Want Promptly to notice a dinner or a bill in your email?")).toBeVisible({ timeout: 20_000 });
  await strip.getByRole("button", { name: "Set it up" }).click();
  const sheet = page.getByRole("dialog", { name: "Suggestions on Today" });
  await sheet.getByRole("button", { name: "Turn on" }).click();
  await expect(sheet).toHaveCount(0);

  // The mail worker looks every 30 seconds.
  await expect(async () => {
    await page.reload();
    await expect(strip.getByRole("button", { name: /^Not this one: / })).toHaveCount(2, { timeout: 4000 });
  }).toPass({ timeout: 90_000, intervals: [5000] });
  await expect(strip.getByText("Dinner with Kate")).toBeVisible();
  await expect(strip.getByText(/\$182\.40, from Northside Energy's email/)).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "s-on.png") });

  await strip.getByRole("button", { name: "Add to calendar: Dinner with Kate" }).click();
  await expect(page.getByText("Added Dinner with Kate to your calendar.")).toBeVisible();
  await expect(strip.getByRole("button", { name: /^Not this one: / })).toHaveCount(1);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(strip.getByRole("button", { name: /^Not this one: / })).toHaveCount(2);

  await strip.getByRole("button", { name: "Not this one: Dinner with Kate" }).click();
  await strip.getByRole("button", { name: "Remind me: Pay the Northside Energy bill" }).click();
  await expect(strip).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(strip).toHaveCount(0);
});
