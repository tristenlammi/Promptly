import type { Page } from "@playwright/test";

import { expect, ready, test } from "../fixtures";

/** Health: write things down in a line, see them, take them back, find them. */

async function openHealth(page: Page): Promise<void> {
  await page.goto("/apps/health");
  await page.waitForURL(/\/apps\/health\/.+/);
  await ready(page);
  // A new file asks what to follow first.
  const start = page.getByRole("button", { name: "Just look around" });
  const log = page.getByRole("button", { name: "Log", exact: true }).first();
  await expect(start.or(log).first()).toBeVisible();
  if (await start.isVisible()) await start.click();
  await expect(log).toBeVisible();
}

test("type it, see it, undo it, and find it in Records", async ({ alice: page }) => {
  await openHealth(page);
  const log = page.getByRole("dialog", { name: "Log" });
  await page.getByRole("button", { name: "Log", exact: true }).first().click();
  await log.getByRole("textbox").first().fill("75.4, 128/82");
  await expect(log.getByText("75.4 kg", { exact: true })).toBeVisible();
  await expect(log.getByText("128/82", { exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(log).toHaveCount(0);
  await expect(page.getByText("Saved: 75.4 kg. 128/82")).toBeVisible();

  await page.getByRole("button", { name: "Records", exact: true }).click();
  await page.getByRole("button", { name: /Everything written down/ }).click();
  await expect(page.getByRole("heading", { name: "Everything written down" })).toBeVisible();
  const lines = page.getByText("128/82", { exact: true });
  await expect(lines.first()).toBeVisible();
  const before = await lines.count(); // one, or more after an earlier run

  const kept = page.waitForResponse((r) => r.request().method() !== "GET" && r.url().includes("/api/items/") && r.ok());
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(lines).toHaveCount(before - 1);
  await kept;
});

test("the ruler works with the keyboard, and an older address still opens", async ({ alice: page }) => {
  await openHealth(page);
  await page.getByRole("button", { name: "Log", exact: true }).first().click();
  const log = page.getByRole("dialog", { name: "Log" });
  await log.getByRole("button", { name: /^Weight/ }).click();
  const ruler = log.getByRole("slider", { name: "Weight" });
  const before = Number(await ruler.getAttribute("aria-valuenow"));
  await ruler.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Number(await ruler.getAttribute("aria-valuenow"))).toBeCloseTo(before + 0.1, 5);
  await page.keyboard.press("Escape");

  await page.goto(`${new URL(page.url()).pathname}?tab=meds`);
  await expect(page.getByRole("heading", { name: "Medicines" })).toBeVisible();
});

test("a tile opens its history, and the week lines everything up", async ({ alice: page }) => {
  await openHealth(page);
  await page.getByRole("button", { name: "Log", exact: true }).first().click();
  const log = page.getByRole("dialog", { name: "Log" });
  await log.getByRole("textbox").first().fill("75.4, 128/82");
  await page.keyboard.press("Enter");
  await expect(log).toHaveCount(0);
  await expect(page.getByText(/needs? \d+ more days?/i)).toHaveCount(0);

  await page.getByRole("button", { name: /^Blood pressure/ }).click();
  await expect(page.getByRole("region", { name: "Blood pressure" })).toBeVisible();
  await page.getByRole("button", { name: "Your week" }).click();
  const week = page.getByRole("region", { name: "Your week" });
  await expect(week.getByText("128/82")).toBeVisible();

  // On a phone it's a page of its own, and going back closes it.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(new URL(page.url()).pathname);
  const pressure = page.getByRole("button", { name: /^Blood pressure/ });
  const more = page.getByRole("button", { name: /more, now and then/ }); // only the first five are always there
  await expect(pressure.or(more).first()).toBeVisible();
  if (!(await pressure.isVisible())) await more.click();
  await pressure.click();
  await expect(page.getByRole("heading", { name: "Blood pressure" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Health" })).toBeVisible();
});
