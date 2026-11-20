import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";

/** "3D buildings" on the web map: off until you turn it on, yours alone, kept
 *  between visits, and the map leans over while a route is showing. (A test stack's
 *  stub map draws nothing; how it looks is checked on a real map with
 *  tools-maps-3d-shots.mjs.) */

function polyline6(points: [number, number][]): string {
  let out = "";
  let last = [0, 0];
  for (const p of points) {
    for (const i of [0, 1]) {
      const now = Math.round(p[i] * 1e6);
      let v = now - last[i];
      last[i] = now;
      v = v < 0 ? ~(v << 1) : v << 1;
      while (v >= 0x20) {
        out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
        v >>= 5;
      }
      out += String.fromCharCode(v + 63);
    }
  }
  return out;
}

const map = (page: Page) => page.locator("[data-buildings3d]");

async function layers(page: Page) {
  await page.getByRole("button", { name: "Map layers" }).click();
  return page.getByRole("group", { name: "Map layers" }).getByRole("switch", { name: /3D buildings/ });
}

test("3D buildings: off by default, yours alone, remembered, and a route leans the map", async ({ alice: page, bob }) => {
  test.setTimeout(90_000);
  const shape = polyline6([[-32.25, 148.6], [-32.6, 148.9], [-33.0, 149.05], [-33.28, 149.1]]);
  await page.route("**/api/maps/route", (r) =>
    r.fulfill({
      json: {
        order: [0, 1],
        routes: [{ km: 150, seconds: 6600, toll: false, highway: false, ferry: false, via_name: "Mitchell Highway", legs: [{ shape, km: 150, seconds: 6600, steps: [] }] }],
      },
    }),
  );

  await page.goto("/maps");
  await expect(map(page)).toHaveAttribute("data-buildings3d", "off", { timeout: 30_000 });
  let choice = await layers(page);
  await expect(choice).toHaveAttribute("aria-checked", "false");

  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/api/maps/look"));
  await choice.click();
  expect((await saved).status()).toBe(200);
  await expect(choice).toHaveAttribute("aria-checked", "true");
  await expect(map(page)).toHaveAttribute("data-buildings3d", "on", { timeout: 30_000 });

  try {
    // Kept between visits, and with a route up the map is looked at from an angle.
    await page.goto("/maps?route=-32.25,148.6,Dubbo;-33.28,149.1,Orange");
    await expect(map(page)).toHaveAttribute("data-buildings3d", "on", { timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Send to my phone" })).toBeVisible({ timeout: 20_000 });
    // Where there's a real map to draw (a test stack's stub has none), it leans.
    if ((await map(page).getAttribute("data-drawn")) === "yes") await expect(map(page)).toHaveAttribute("data-pitch", "45", { timeout: 30_000 });

    // Somebody else's map is as it always was.
    await bob.goto("/maps");
    await expect(map(bob)).toHaveAttribute("data-buildings3d", "off", { timeout: 30_000 });
    await expect(await layers(bob)).toHaveAttribute("aria-checked", "false");
  } finally {
    // (The switch reads "off" until the map's settings have arrived.)
    const settings = page.waitForResponse((r) => r.url().includes("/api/maps/config"));
    await page.goto("/maps");
    await settings;
    await expect(map(page)).toHaveAttribute("data-buildings3d", /on|off/);
    await page.waitForTimeout(300);
    choice = await layers(page);
    if ((await choice.getAttribute("aria-checked")) === "true") {
      const undone = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/api/maps/look"));
      await choice.click();
      await undone;
    }
  }
  await expect(map(page)).toHaveAttribute("data-buildings3d", "off", { timeout: 30_000 });
});
