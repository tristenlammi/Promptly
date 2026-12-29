import AxeBuilder from "@axe-core/playwright";

import { seriousFindings } from "../lib/axe";
import type { Page } from "@playwright/test";

import { expect, ready, test } from "../fixtures";

/** Accessibility (PH-7): the Photos screens have no serious or critical
 *  WCAG 2 A/AA problems axe can find. */

async function scan(page: Page, what: string, include?: string) {
  await page.mouse.move(0, 0); // no hover colours
  let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
  if (include) builder = builder.include(include);
  const { violations } = await builder.analyze();
  // White on the brand terracotta is tracked on its own (lib/axe.ts).
  const bad = await seriousFindings(page, what, violations);
  return bad;
}

test("Photos screens pass an accessibility scan", async ({ dana: page }) => {
  test.setTimeout(120_000);
  const found: string[] = [];
  // Only Photos' own area — the app shell is checked elsewhere.
  const main = "main";

  await page.goto("/files/photos");
  await ready(page);
  await expect(page.locator("[data-photo]").first()).toBeVisible();
  found.push(...(await scan(page, "photos home", main)));

  await page.locator("[data-photo]").first().click();
  await expect(page.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  found.push(...(await scan(page, "viewer", "[role=dialog], .fixed")));
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("img", { name: "Photo being edited" })).toBeVisible();
  found.push(...(await scan(page, "editor", "[aria-label='Edit photo']")));
  await page.getByRole("tab", { name: "Adjust" }).click();
  found.push(...(await scan(page, "editor adjust", "[aria-label='Edit photo']")));
  await page.keyboard.press("Escape");

  for (const [path, what] of [
    ["/files/photos/albums", "albums"],
    ["/files/photos/people", "people"],
    ["/files/photos/places", "places"],
    ["/files/photos/cleanup", "cleanup"],
    ["/files/photos/search?q=sunset", "search"],
    ["/files/photos/setup", "setup"],
  ] as const) {
    await page.goto(path);
    await ready(page);
    await page.waitForTimeout(1200); // (Rooms keeps a stream open, so the network is never quiet)
    found.push(...(await scan(page, what, main)));
  }
  await page.getByRole("button", { name: "Next" }).click();
  found.push(...(await scan(page, "setup: understand", main)));

  await page.goto("/files/photos/albums");
  await ready(page);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "New smart album" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.waitForTimeout(600); // the dialog's fade-in, or axe measures half-faded text
  found.push(...(await scan(page, "smart album dialog", "[role=dialog]")));

  expect(found, found.join("\n")).toEqual([]);
});
