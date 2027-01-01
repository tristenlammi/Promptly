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

const pad = (n: number) => String(n).padStart(2, "0");

test("a watch's night and day: as they went, and never a word about a night it didn't record", async ({ bob: page }) => {
  await openHealth(page);
  const file = new URL(page.url()).pathname;
  const auth = await page.evaluate(async () => (await (await fetch("/api/auth/refresh", { method: "POST" })).json()).access_token as string);
  const today = (await (await page.request.get("/api/items/k/health/detail", { headers: { Authorization: `Bearer ${auth}` } })).json()).day as string;
  const source = { name: "Pretend Watch", kind: "watch" };
  const day = (n: number) => {
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - n);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  };
  const bring = async (body: object) => {
    const r = await page.request.post("/api/items/k/health/import", { headers: { Authorization: `Bearer ${auth}` }, data: body });
    expect(r.ok(), await r.text()).toBe(true);
  };
  // As if no watch ever sent anything, also on a second run.
  const at = `/api/items/${file.split("/").pop()}`;
  const doc = await (await page.request.get(at, { headers: { Authorization: `Bearer ${auth}` } })).json();
  const clean = { ...doc.data, watch: {}, sources: [], gone: [], settings: { ...doc.data.settings, today_tiles: [] } };
  expect((await page.request.put(at, { headers: { Authorization: `Bearer ${auth}` }, data: { data: clean, base_revision: doc.revision } })).ok()).toBe(true);

  // The night before last, and a heart rate from just after midnight. Nothing of last night.
  const stages = [["awake", 600], ["light", 9000], ["deep", 4200], ["rem", 5400], ["light", 7200]];
  const night = (n: number) => ({ id: `e2e-${day(n)}`, type: "sleep", start: `${day(n + 1)}T16:00:00Z`, end: `${day(n + 1)}T23:20:00Z`, deep: 70, rem: 90, light: 270, awake: 10, stages, source });
  await bring({
    days: [{ day: today, metric: "heart", value: 61, low: 55, high: 70, source }, { day: today, metric: "steps", value: 900, source }],
    details: [{ day: today, metric: "heart", values: Array.from({ length: 120 }, (_, i) => 55 + (i % 15)), source }, { day: today, metric: "steps", values: [900], source }],
    records: [],
    deleted: [],
  });
  await page.goto(`${file}?look=heart`);
  const heart = page.getByRole("region", { name: "Heart rate" });
  await expect(heart.getByRole("img", { name: /^Heart rate, today/ })).toBeVisible();
  await expect(heart.getByText("Lowest", { exact: true })).toBeVisible();
  await expect(page.getByText(/(short|poor|restless|good|ordinary) night/i)).toHaveCount(0);

  await bring({ days: [], records: [night(0)], deleted: [] });
  await page.goto(`${file}?look=sleep`);
  const sleep = page.getByRole("region", { name: "Sleep" });
  await expect(sleep.getByRole("img", { name: /^The phases of the night: Deep 1h 10m/ })).toBeVisible();
  await expect(sleep.getByText(/up once|Asleep after/).first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(file);
  await expect(page.getByRole("button", { name: /7h 10m/ }).first()).toBeVisible();
});
