import type { Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";
import { scan } from "../lib/notes";

/** Habits, the main journey: added in one line, ticked on the board, seen in
 *  the app and in Tasks, and undone. Then a phone, where nothing lies over
 *  the words. */

const NAME = `Stretch ${stamp}`;
const circle = (page: Page) => page.getByRole("button", { name: new RegExp(`^${NAME}\\.`) });

async function openHabits(page: Page): Promise<void> {
  await page.goto("/apps/habits");
  await ready(page);
  await expect(page.getByRole("button", { name: "New habit" }).first()).toBeVisible();
}

/** Added in one line, from the open page. */
async function addOne(page: Page): Promise<void> {
  await page.getByRole("button", { name: "New habit" }).first().click();
  const add = page.getByRole("dialog", { name: "New habit" });
  await add.getByRole("textbox").first().fill(`${NAME} every morning`);
  await expect(add.getByText(NAME, { exact: true })).toBeVisible();
  await expect(add.getByText("Every morning")).toBeVisible();
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(circle(page)).toHaveAccessibleName(/Not yet/);
}

test.describe("habits", () => {
  test("add one in a line, tick it on the board, see it in the app, undo", async ({ alice: page }) => {
    await openHabits(page);
    await addOne(page);

    // The board has the same circle. A tap fills it.
    await page.goto("/");
    await ready(page);
    const tile = page.getByRole("region", { name: "Habits" });
    await expect(circle(page)).toHaveAccessibleName(/Not yet/);
    // The tile is as high as its circles need.
    const spare = await tile.evaluate((el) => {
      const room = el.querySelector(".hc-fit") as HTMLElement;
      return room.clientHeight - (room.querySelector(".hc-row") as HTMLElement).offsetHeight;
    });
    expect(spare).toBeGreaterThanOrEqual(-1);
    expect(spare).toBeLessThan(90);
    await circle(page).click();
    await expect(page.getByText(`${NAME}: done`)).toBeVisible();
    await expect(circle(page)).toHaveAccessibleName(/Done/);

    // The app and Tasks have the same tick.
    await openHabits(page);
    await expect(circle(page)).toHaveAccessibleName(/Done/);
    await page.goto("/apps/tasks");
    await ready(page);
    await expect(circle(page)).toHaveAccessibleName(/Done/);

    // Taken back here, it's taken back there.
    await circle(page).click();
    await expect(circle(page)).toHaveAccessibleName(/Not yet/);
    await page.getByRole("button", { name: "Undo" }).last().click();
    await expect(circle(page)).toHaveAccessibleName(/Done/);
    await circle(page).click();
    await expect(circle(page)).toHaveAccessibleName(/Not yet/);
    await openHabits(page);
    await expect(circle(page)).toHaveAccessibleName(/Not yet/);
  });

  test("doing it together offers who lives here, and isn't there for a guest", async ({ alice: page }) => {
    await openHabits(page);
    await page.getByRole("button", { name: "New habit" }).first().click();
    let add = page.getByRole("dialog", { name: "New habit" });
    await add.getByRole("textbox").first().fill("Walk every day");
    const asked = page.waitForRequest((r) => r.url().includes("/api/people/search") && r.url().includes("home=true"));
    await add.getByText("With the family").click();
    await asked;
    await expect(add.getByText("People at home")).toBeVisible();

    await page.route("**/api/auth/me", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), lives_here: false } });
    });
    await openHabits(page);
    await page.getByRole("button", { name: "New habit" }).first().click();
    add = page.getByRole("dialog", { name: "New habit" });
    await add.getByRole("textbox").first().fill("Walk every day");
    await expect(add.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
    await expect(add.getByText("With the family")).toHaveCount(0);
  });

  test("on a phone the first view cuts no words, the end scrolls clear of the +, and it can be used by everybody", async ({ alice: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openHabits(page);
    if (!(await circle(page).isVisible())) await addOne(page);
    await page.waitForTimeout(700); // it has come in
    const under = () =>
      page.evaluate(() => {
        const plus = document.querySelector(".ui-float")!.getBoundingClientRect();
        return Array.from(document.querySelectorAll(".hb-lab b, .hb-lab span, .hb-row b, .hb-row b + span"))
          .filter((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const r = range.getBoundingClientRect();
            return r.right > plus.left && r.left < plus.right && r.bottom > plus.top + 2 && r.top < plus.bottom - 2;
          })
          .map((el) => el.textContent);
      });
    expect(await under()).toEqual([]);
    await page.locator(".hb-row").last().scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      const pane = document.querySelector(".hb")!.parentElement!;
      pane.scrollTop = pane.scrollHeight;
    });
    expect(await under()).toEqual([]);
    expect(await scan(page, "Habits on a phone")).toEqual([]);

    // Away with it again: it goes to the Trash.
    await page.locator(".hb-row").filter({ hasText: NAME }).click();
    const sheet = page.getByRole("dialog", { name: new RegExp(NAME) });
    await sheet.getByRole("button", { name: `More for ${NAME}` }).click();
    await page.getByRole("menuitem", { name: /^Delete/ }).click();
    await expect(circle(page)).toHaveCount(0);
  });
});
