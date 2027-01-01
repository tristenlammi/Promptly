import { expect, ready, test } from "../fixtures";

test.describe("the list of chats", () => {
  test("older chats load as you scroll, and folders show their own chats", async ({ alice: page }) => {
    await page.goto("/chat");
    await ready(page);
    const chats = page.getByRole("navigation", { name: "Your chats" });

    // The seed's 70 old chats (plus every earlier run's chats) are more
    // than one page, so the oldest isn't there until you scroll to it.
    const more = chats.getByRole("button", { name: "Older chats" });
    await expect(more).toHaveCount(1);
    const oldest = chats.getByRole("link", { name: "E2E archive-era chat 00", exact: true });
    await expect(oldest).toHaveCount(0);

    await expect(async () => {
      if (await more.count()) await more.scrollIntoViewIfNeeded();
      await expect(oldest).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 45_000 }); // grows with every earlier run's chats

    // A folder whose only chat is old, far outside any page of recent chats.
    // Its count comes from the server, not from what happens to be loaded.
    const folder = chats.getByRole("button", { name: /^E2E old folder 1/ });
    await expect(folder).toHaveAttribute("aria-expanded", "false");
    await folder.click();
    await expect(chats.getByRole("link", { name: "E2E filed chat", exact: true })).toBeVisible();
  });

  test("a phone has the list first, then the chat, and Back is the list", async ({ alice: page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.goto("/chat");
    await ready(page);
    await page.getByRole("navigation", { name: "Your chats" }).getByRole("link", { name: "New chat", exact: true }).first().click();
    await expect(page.getByRole("textbox", { name: "Message Promptly..." })).toBeVisible();
    // The box to write in has the dock's place.
    await expect(page.getByRole("navigation", { name: "Dock" })).toBeHidden();
    await page.goBack();
    await expect(page.getByRole("navigation", { name: "Your chats" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Dock" })).toBeVisible();
  });
});
