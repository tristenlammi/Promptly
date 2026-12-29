import type { Page } from "@playwright/test";

import { dock, expect, ready, stamp, test } from "../fixtures";

/** Macros, the main journey: a meal gets a name, the name puts it in today,
 *  Undo takes it out, and the dock says which app this is. */

// The second one logs the meal the first one makes.
test.describe.configure({ mode: "serial" });

const NAME = `Porridge ${stamp}`;
const line = (page: Page) => page.locator(".mc-line-of-day .mc-row:not([data-pencil])").filter({ hasText: NAME });

test("make a meal, log it by its name, undo", async ({ alice: page }) => {
  await page.goto("/apps/meals");
  await ready(page);
  const not = page.getByRole("button", { name: "Not now" });
  const box = page.getByRole("textbox", { name: "What did you eat?" });
  await expect(box).toBeVisible();
  if (await not.isVisible()) await not.click();

  // Made of two foods.
  await page.getByRole("tab", { name: "Meals", exact: true }).click();
  await page.getByRole("button", { name: /^(Make a meal|New meal)$/ }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("textbox", { name: "Name", exact: true }).fill(NAME);
  for (const food of ["egg", "banana"]) {
    await sheet.getByRole("textbox", { name: "Add a food" }).fill(food);
    await sheet.getByRole("button", { name: new RegExp(`^Add ${food}`, "i") }).first().click();
  }
  await expect(sheet.locator(".mc-items li")).toHaveCount(2);
  await sheet.getByRole("button", { name: /^Save, \d+ calories$/ }).click();
  await expect(page.getByRole("button", { name: `Put ${NAME} in today` })).toBeVisible();

  // Its name is enough.
  await page.getByRole("tab", { name: "Today", exact: true }).click();
  await box.fill(NAME.toLowerCase());
  await page.getByRole("button", { name: "Put it in", exact: true }).click();
  await expect(line(page)).toHaveCount(1);
  await expect(page.getByText("In, today", { exact: true })).toBeVisible();
  await expect(box).toHaveValue("");

  // It's in the file, and at a file's address this is still Macros.
  const id = page.url().match(/[0-9a-f-]{36}/)![0];
  await page.goto(`/files/item/${id}`);
  await ready(page);
  await expect(line(page)).toHaveCount(1);
  await expect(dock(page).getByRole("link", { name: /^Macros/ })).toHaveAttribute("aria-current", "page");
  await expect(dock(page).locator("[aria-current=page]")).toHaveCount(1);

  // Again, and taken back under its own line.
  await box.fill(NAME);
  await page.getByRole("button", { name: "Put it in", exact: true }).click();
  await expect(line(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Undo", exact: true }).first().click();
  await expect(line(page)).toHaveCount(1);
  await page.reload();
  await ready(page);
  await expect(line(page)).toHaveCount(1);
});

test("its name is enough in a chat and in Ask too", async ({ alice: page }) => {
  const reply = page.locator(".promptly-message:not(.flex-row-reverse)");
  await page.goto("/chat");
  await ready(page);
  await page.getByPlaceholder(/^Message Promptly/).fill(`log my ${NAME}`);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(reply.last()).toContainText(new RegExp(`${NAME}.*today`));

  // Undo under the answer takes back that one only.
  await page.goto("/apps/meals");
  await ready(page);
  await expect(line(page)).toHaveCount(2);
  await page.goBack();
  await ready(page);
  await page.getByRole("button", { name: "Undo", exact: true }).last().click();
  await expect(page.getByText("Undone")).toBeVisible();

  // Ask, beside the open page: it's there at once.
  await page.goto("/apps/meals");
  await ready(page);
  await expect(line(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Ask about your food" }).click();
  const ask = page.getByRole("complementary", { name: "Ask" });
  await ask.getByRole("textbox").fill(`log half my ${NAME}`);
  await ask.getByRole("textbox").press("Enter");
  await expect(ask).toContainText(new RegExp(`${NAME}.*today`, "i"));
  await expect(line(page)).toHaveCount(2);
});
