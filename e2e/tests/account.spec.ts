import { dock, expect, ready, test, youMenu } from "../fixtures";

test.describe("account", () => {
  test("Settings is one list with an address for each part, old addresses lead there, and the search finds one setting", async ({ alice: page }) => {
    await page.goto("/files");
    await ready(page);
    await (await youMenu(page)).getByRole("menuitem", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings/);

    const list = page.getByRole("navigation", { name: "Settings" });
    await list.getByRole("link", { name: /^Passwords and devices/ }).click();
    await expect(page).toHaveURL(/\/settings\/safe$/);
    await expect(page.getByText("Two-step verification", { exact: true })).toBeVisible();
    // The server's part is for admins.
    await expect(list.getByText("This Promptly")).toHaveCount(0);

    // Where it was before.
    for (const [old, now] of [["/account", /\/settings/], ["/account/security", /\/settings\/safe/], ["/account/notifications", /\/settings\/notifications/]] as const) {
      await page.goto(old);
      await expect(page).toHaveURL(now);
    }

    // One setting, found by a word, and shown.
    await page.goto("/settings");
    await ready(page);
    await page.getByRole("searchbox", { name: "Search in settings" }).fill("quiet");
    await page.getByRole("link", { name: /Quiet hours/ }).first().click();
    await expect(page).toHaveURL(/\/settings\/notifications#quiet/);
    await expect(page.getByRole("switch", { name: /Quiet hours/ })).toBeInViewport();
  });

  test("everything about you is one menu in the dock", async ({ alice: page }) => {
    await page.goto("/files");
    await ready(page);
    const menu = await youMenu(page);
    for (const item of ["Settings", "What's new", "Colours", "Archived chats", "Trash", "Send feedback", "Log out"]) {
      await expect(menu.getByRole("menuitem", { name: item })).toBeVisible();
    }
    await expect(menu.getByRole("menuitem", { name: /^(Light|Dark)$/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(dock(page).getByRole("button", { name: /^You/ })).toBeFocused();
  });
});
