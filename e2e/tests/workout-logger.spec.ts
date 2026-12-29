import type { Page } from "@playwright/test";

import { dock, expect, ready, test } from "../fixtures";

/** Logging a workout on a phone, picking as you go: set it up in one tap,
 *  choose an exercise, hold the plus to go on, tick the sets, rest, finish. */

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/files");
  await ready(page);
  return (await seen).headers()["authorization"];
}

test("a workout on a phone: pick, hold to step, tick the sets, rest, finish", async ({ alice: page }) => {
  test.setTimeout(120_000);
  const headers = { Authorization: await bearer(page) };
  await page.request.post("/api/items/store/workout", { headers });
  const made = await page.request.post("/api/items", { headers, data: { kind: "workout" } });
  expect(made.ok()).toBe(true);
  const fileId = (await made.json()).file_id as string;
  try {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/apps/workout/${fileId}`);
    const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
    // A new Workout asks three things first; one from an earlier run doesn't.
    const skip = button("Skip this");
    const start = button("Start, and pick as I go");
    await expect(skip.or(start).first()).toBeVisible({ timeout: 30_000 });
    if (await skip.isVisible()) await skip.click();
    await start.click();

    await page.getByRole("searchbox", { name: "Search" }).fill("bench press");
    await page.locator(".wk-pick li button").first().click();
    await button("Fewer sets").click();
    await button("Start").click();

    // A tap on plus is one more; holding it goes on, and letting go stops it.
    const reps = page.getByRole("button", { name: /Type how many$/ });
    const value = async () => parseInt((await reps.getAttribute("aria-label")) ?? "", 10);
    const more = button("More");
    await expect(more).toBeVisible();
    const from = await value();
    await more.click();
    await expect.poll(value).toBe(from + 1);
    await more.hover();
    await page.mouse.down();
    await expect.poll(value).toBeGreaterThanOrEqual(from + 4);
    await page.mouse.up();
    const held = await value();
    await page.waitForTimeout(400);
    expect(await value()).toBe(held);

    // The set is in, and the rest counts down.
    await button("Set 1 done").click();
    await expect(page.getByRole("group", { name: "Sets" }).getByRole("button", { name: /^Set 1: / })).toBeVisible();
    await expect(page.getByRole("timer", { name: "Rest left" })).toBeVisible();
    await button("Skip").click();
    await expect(page.getByRole("timer", { name: "Rest left" })).toHaveCount(0);

    // At the file's own address the dock still says Workout, and it goes on.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/files/item/${fileId}`);
    await ready(page);
    await expect(dock(page).getByRole("link", { name: /^Workout/ })).toHaveAttribute("aria-current", "page");
    await button("Back to it").click();
    await expect(button("Set 2 done")).toBeVisible();
    await button("Finish").first().click();
    await expect(page.getByRole("heading", { name: "Good work" })).toBeVisible();
    await button("Done").click();
    await expect(page.getByRole("img", { name: /, done$/ }).or(page.getByRole("button", { name: /, done$/ })).first()).toBeVisible();
  } finally {
    // The file too: a workout left half done would be there on the next run.
    await page.request.delete(`/api/files/${fileId}`, { headers });
    await page.request.delete("/api/items/store/workout", { headers });
  }
});
