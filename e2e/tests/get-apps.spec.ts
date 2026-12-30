import { allApps, expect, test } from "../fixtures";
import { bearer } from "../lib/home";

/** An app you get or remove is in, or gone from, your apps at once: nothing
 *  waits for a reload. */
test("an app you get is in your apps right away, and gone right after you remove it", async ({ alice: page }) => {
  const headers = { Authorization: await bearer(page) };
  const store = (await (await page.request.get("/api/items/store", { headers })).json()) as { items: { kind: string; installed: boolean }[] };
  const had = store.items.some((i) => i.kind === "mealplan" && i.installed);
  await page.request.delete("/api/items/store/mealplan", { headers });
  try {
    const loaded = page.waitForResponse((r) => r.url().endsWith("/api/items/launcher") && r.ok());
    await page.goto("/apps");
    await loaded;
    const mine = page.getByRole("button", { name: "Open Recipes" });
    await expect(mine).toHaveCount(0);

    await page.getByRole("button", { name: "Get apps" }).click();
    await page.getByRole("button", { name: "Get Recipes" }).click();
    await expect(page.getByRole("button", { name: "Open Recipes" })).toBeVisible();
    await expect((await allApps(page)).getByRole("link", { name: "Recipes" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Your apps" }).click();
    await expect(mine).toBeVisible();

    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await page.getByRole("button", { name: "Remove Recipes", exact: true }).click();
    await page.getByRole("dialog", { name: "Remove Recipes?" }).getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("button", { name: "Remove Recipes", exact: true })).toHaveCount(0);
    const sheet = await allApps(page);
    await expect(sheet.getByRole("link", { name: "Notes" })).toBeVisible();
    await expect(sheet.getByRole("link", { name: "Recipes" })).toHaveCount(0);
  } finally {
    if (had) await page.request.post("/api/items/store/mealplan", { headers });
  }
});
