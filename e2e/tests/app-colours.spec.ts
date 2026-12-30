import type { Page } from "@playwright/test";

import { allApps, dock, expect, ready, test } from "../fixtures";
import { bearer, call } from "../lib/home";

/** An app in a colour of one's own: from its right-click menu, everywhere at
 *  once, kept, and back to the usual. */

const colourOf = (page: Page, name: RegExp) =>
  dock(page)
    .getByRole("link", { name })
    .locator(".ui-mark")
    .evaluate((el) => getComputedStyle(el).backgroundColor);
const BLUE = "rgb(47, 127, 224)";

test("an app gets a colour of its own, and the usual one back", async ({ alice: page }, info) => {
  const shot = async (name: string) => info.attach(name, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" });
  const headers = await bearer(page);
  await call(page, headers, "PATCH", "/auth/me/preferences", { app_colours: { calendar: null, files: null }, nav_app_icons: "color" });
  await page.goto("/today");
  await ready(page);
  const usual = await colourOf(page, /^Calendar/);
  expect(usual).toBe("rgb(24, 140, 235)");

  await dock(page).getByRole("link", { name: /^Calendar/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Colour" }).click();
  const box = page.getByRole("dialog", { name: "Calendar’s colour" });
  await expect(box).toBeVisible();
  await shot("picker");
  const kept = page.waitForResponse((r) => r.url().endsWith("/auth/me/preferences") && r.ok());
  await box.getByRole("radio", { name: "Blue", exact: true }).click();
  await expect(box.getByRole("radio", { name: "Blue", exact: true })).toHaveAttribute("aria-checked", "true");
  expect(await colourOf(page, /^Calendar/)).toBe(BLUE);
  await kept;
  // Any other: a light one gets a dark icon.
  await box.getByLabel("Any colour").fill("#ffe066");
  await expect.poll(() => colourOf(page, /^Calendar/)).toBe("rgb(255, 224, 102)");
  const ink = await dock(page).getByRole("link", { name: /^Calendar/ }).locator(".ui-mark").evaluate((el) => {
    const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    c.fillStyle = getComputedStyle(el).color;
    c.fillRect(0, 0, 1, 1);
    return c.getImageData(0, 0, 1, 1).data[0];
  });
  expect(ink).toBeLessThan(90);
  await shot("a light one");
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();

  // The same after a reload, under All apps, and on the vault's own dock.
  await page.reload();
  await ready(page);
  await expect.poll(() => colourOf(page, /^Calendar/)).toBe("rgb(255, 224, 102)");
  await allApps(page);
  await shot("all apps");
  await page.getByRole("dialog", { name: "All apps" }).getByRole("link", { name: "Files", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Colour" }).click();
  await expect(page.getByRole("dialog", { name: "Files’ colour" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/passwords/");
  await expect.poll(() => colourOf(page, /^Calendar/), { timeout: 20_000 }).toBe("rgb(255, 224, 102)");

  // Settings has them all, and the way back.
  await page.goto("/settings/look#app-colours");
  await ready(page);
  await expect(page.getByRole("button", { name: "Calendar, change its colour" })).toBeVisible();
  await page.getByRole("button", { name: "Calendar, change its colour" }).scrollIntoViewIfNeeded();
  await shot("settings");
  await page.getByRole("button", { name: "All back to the usual" }).click();
  await expect.poll(() => colourOf(page, /^Calendar/)).toBe(usual);
  await page.goto("/apps");
  await ready(page);
  await shot("apps page");
  await page.setViewportSize({ width: 390, height: 844 });
  await allApps(page);
  await shot("phone");
});
