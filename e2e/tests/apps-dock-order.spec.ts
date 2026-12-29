import type { Page } from "@playwright/test";

import { dock, expect, test } from "../fixtures";
import { bearer } from "../lib/home";

/** Apps → Edit: the apps in the dock can be put in order, by mouse or
 *  keyboard, without unpinning them. */

const NAMES = ["Rooms", "Calendar", "Maps"];
/** The dock's names, left to right, without a count behind one ("Rooms, 3 unread"). */
const dockOrder = (page: Page) =>
  dock(page)
    .getByRole("link")
    .evaluateAll((links, names) => links.map((a) => (a.getAttribute("aria-label") ?? "").split(",")[0]).filter((n) => names.includes(n)), NAMES);

test("the dock's apps can be put in order from Edit", async ({ alice: page }) => {
  const headers = { Authorization: await bearer(page) };
  const me = (await (await page.request.get("/api/auth/me", { headers })).json()) as { settings?: { nav_apps?: string[] } };
  // Tasks and the other apps kept in a file come a moment after the rest.
  const loaded = page.waitForResponse((r) => r.url().endsWith("/api/items/launcher") && r.ok());
  await page.goto("/apps");
  await loaded;
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  // Start from an empty dock: a run that stopped part way (this one
  // or another that pins apps) can leave apps pinned.
  const offs = page.getByRole("region", { name: "Dock order" }).getByRole("button", { name: /^Take .* off the dock$/ });
  for (let n = await offs.count(); n > 0; n--) {
    await offs.first().click();
    await expect(offs).toHaveCount(n - 1);
  }
  for (const name of NAMES) await page.getByRole("button", { name: `Keep ${name} in the dock` }).click();
  const list = page.getByRole("region", { name: "Dock order" });
  await expect(list.getByRole("button", { name: /^Move / })).toHaveCount(3);
  await expect.poll(() => dockOrder(page)).toEqual(["Rooms", "Calendar", "Maps"]);

  try {
    // By mouse: Maps to the top. The mouse works in window coordinates, so
    // the list has to be on screen (apps other specs installed push it down).
    await list.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const from = (await list.getByRole("button", { name: "Move Maps" }).boundingBox())!;
    const to = (await list.getByRole("button", { name: "Move Rooms" }).boundingBox())!;
    await page.mouse.move(from.x + 40, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, from.y - 10, { steps: 5 });
    await page.mouse.move(to.x + 40, to.y + 2, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => dockOrder(page)).toEqual(["Maps", "Rooms", "Calendar"]);

    // By keyboard: Rooms down one.
    await list.getByRole("button", { name: "Move Rooms" }).focus();
    await page.keyboard.press("Space");
    await page.waitForTimeout(250);
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(250);
    await page.keyboard.press("Space");
    await page.waitForTimeout(250);
    await expect.poll(() => dockOrder(page)).toEqual(["Maps", "Calendar", "Rooms"]);

    // Using the list doesn't close Edit, and the order is saved.
    await expect(page.getByRole("button", { name: "Done", exact: true })).toBeVisible();
    await page.waitForTimeout(500);
    await page.reload();
    await expect.poll(() => dockOrder(page)).toEqual(["Maps", "Calendar", "Rooms"]);

    // Taking one off from the list.
    await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
    await page.getByRole("region", { name: "Dock order" }).getByRole("button", { name: "Take Calendar off the dock" }).click();
    await expect.poll(() => dockOrder(page)).toEqual(["Maps", "Rooms"]);
  } finally {
    // Leave the shared test account's dock as it was (Files and Chats in it).
    await page.request.patch("/api/auth/me/preferences", { headers, data: { nav_apps: me.settings?.nav_apps ?? null } });
  }
});
