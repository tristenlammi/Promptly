import type { Locator, Page } from "@playwright/test";

import { expect, ready, test } from "../fixtures";

const composer = (page: Page) => page.getByPlaceholder(/^Message Promptly/);
const userMsgs = (page: Page) => page.locator(".promptly-message.flex-row-reverse");
const replies = (page: Page) => page.locator(".promptly-message:not(.flex-row-reverse)");

async function newChat(page: Page) {
  await page.goto("/chat");
  await ready(page);
}

async function say(page: Page, text: string) {
  const before = await replies(page).count();
  await composer(page).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(replies(page)).toHaveCount(before + 1);
  await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
}

test.describe("chat feel", () => {
  // The keyboard makes the page smaller on Android, so a small page is what
  // a phone with the keyboard up looks like. Upright, then held sideways.
  for (const [how, size] of [["upright", { width: 412, height: 537 }], ["sideways", { width: 740, height: 190 }]] as const) {
    test(`a long message stays above the phone's keyboard, ${how}`, async ({ alice: page }) => {
      await page.setViewportSize(size);
      await page.goto("/chat?new=1");
      await ready(page);
      const box = composer(page);
      await expect(box).toBeEnabled();
      await expect.poll(() => box.evaluate((el) => el.clientHeight)).toBeLessThan(50); // one line while empty
      const lines = Array.from({ length: 14 }, (_, i) => `line ${i + 1} of a long message`);
      for (const n of [5, 14]) {
        await box.fill(lines.slice(0, n).join("\n"));
        await expect(page.getByRole("button", { name: "Send message" })).toBeInViewport({ ratio: 1 });
        await expect(box).toBeInViewport({ ratio: 1 });
      }
      await box.press("End");
      await box.pressSequentially(" and the end");
      // The line being written is the one in sight, and nothing had to scroll for it.
      expect(await box.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
      expect(await box.evaluate((el) => { for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollTop > 0) return p.className; return null; })).toBeNull();
      await expect(page.getByRole("button", { name: "Plan meals for this week" })).toBeHidden();
      await box.fill("");
      if (how === "upright") await expect(page.getByRole("button", { name: "Plan meals for this week" })).toBeVisible();
    });
  }

  test("Enter while composing CJK text doesn't send", async ({ alice: page }) => {
    await newChat(page);
    await composer(page).fill("你好");
    // What an input method sends while a candidate is being chosen.
    await composer(page).dispatchEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true, bubbles: true });
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/\/chat$/);
    await expect(composer(page)).toHaveValue("你好");
  });

  test("any turn can be edited or regenerated, not just the last", async ({ alice: page }) => {
    await newChat(page);
    await say(page, "first question");
    await say(page, "second question");

    await expect(page.getByRole("button", { name: "Regenerate reply" })).toHaveCount(2);
    await userMsgs(page).first().getByRole("button", { name: "More actions" }).click();
    await expect(page.getByText("Edit & resend")).toBeVisible();
  });

  test("a message's menus aren't cut off, also right above the message box", async ({ alice: page }) => {
    await page.setViewportSize({ width: 1280, height: 520 });
    await newChat(page);
    await say(page, "first question");
    await say(page, "second question");

    // What's really on top at its edges: a clipped menu isn't there to hit.
    const whole = async (items: Locator) => {
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await page.mouse.move(0, 0);
      const there = () =>
        menu.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return [r.top + 3, r.top + r.height / 2, r.bottom - 3].map((y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y)));
        });
      await expect.poll(there).toEqual([true, true, true]);
      return items.count();
    };
    // The first under the top edge, the last right above the message box.
    for (const message of [userMsgs(page).first(), userMsgs(page).last()]) {
      await message.scrollIntoViewIfNeeded();
      await message.getByRole("button", { name: "More actions" }).click();
      expect(await whole(page.getByRole("menuitem"))).toBeGreaterThan(1);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    }
    const other = page.getByRole("button", { name: "Regenerate with a different model" }).last();
    if (await other.count()) {
      await other.click();
      expect(await whole(page.getByRole("menuitemradio"))).toBeGreaterThan(1);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    }
  });

  test("a question left without an answer can be sent again", async ({ alice: page }) => {
    await newChat(page);
    await say(page, "will this get answered?");
    const id = new URL(page.url()).pathname.split("/").pop();
    // As if the reply never arrived: drop it from what the page loads.
    await page.route(`**/api/chat/conversations/${id}`, async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.messages = (body.messages as Array<{ role: string }>).filter((m) => m.role !== "assistant");
      await route.fulfill({ response: res, json: body });
    }, { times: 1 });
    await page.reload();
    await ready(page);

    await page.getByRole("button", { name: "No reply yet, send again" }).click();
    await expect(replies(page).last()).toContainText("will this get answered?");
  });

  test("a new question scrolls to the top with room for the answer", async ({ alice: page }) => {
    await page.setViewportSize({ width: 1366, height: 640 });
    await newChat(page);
    for (let i = 0; i < 5; i++) await say(page, `filler message number ${i} to fill the screen`);

    await composer(page).fill("[slow] and now a long answer");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText(/word2\b/)).toBeVisible();
    await page.waitForTimeout(800); // the smooth scroll

    const scroller = page.getByRole("region", { name: "Chat", exact: true }).locator(".promptly-scroll").first();
    const top = await scroller.evaluate((el) => el.getBoundingClientRect().top);
    const bubbleTop = await userMsgs(page).last().evaluate((el) => el.getBoundingClientRect().top);
    expect(bubbleTop - top).toBeLessThan(80);
    await page.getByRole("button", { name: "Stop generating" }).click();
  });

  test("a rejected send explains itself", async ({ alice: page }) => {
    await newChat(page);
    await page.route("**/api/chat/conversations/*/messages", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 429, contentType: "text/html", body: "<html>429 Too Many Requests</html>" })
        : route.fallback()
    );
    await composer(page).fill("hello?");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Too many requests at once. Wait a moment and try again.").first()).toBeVisible();
    await expect(page.getByText(/status code 429/)).toHaveCount(0);
    // The message isn't lost: it stays, ready to send again.
    await expect(page.locator(".promptly-message.flex-row-reverse").last()).toContainText("hello?");
  });
});
