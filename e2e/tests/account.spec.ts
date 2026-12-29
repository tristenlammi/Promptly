import { dock, expect, ready, test, youMenu } from "../fixtures";

test.describe("account", () => {
  test("the settings page has its own address, and a section link opens at that section", async ({ alice: page }) => {
    // V25: it lived at /account/security while showing Profile.
    await page.goto("/files");
    await ready(page);
    await (await youMenu(page)).getByRole("menuitem", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/account$/);

    await page.goto("/account/security");
    await ready(page);
    await expect(page.locator("#section-security")).toBeInViewport();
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
