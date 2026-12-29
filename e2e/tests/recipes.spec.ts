import path from "node:path";

import type { Page } from "@playwright/test";

import { expect, stamp, test } from "../fixtures";
import { notesReady, scan } from "../lib/notes";

/** Recipes: a page saved the way the desktop browser will send it (with and
 *  without structured data), read in the person's measures, cooked on a
 *  phone, planned into a week with its grocery list, and eaten in Macros.
 *
 *  RECIPES_SHOTS=<folder> also keeps a picture of each screen there. */

const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(350); // sheets and toasts settle
  await page.screenshot({ path: path.join(process.env.RECIPES_SHOTS ?? "test-results", `recipes-${name}.png`) });
};

const ROAST = `Lemon chicken ${stamp}`;
const SCONES = `Plain scones ${stamp}`;

const JSON_LD = {
  "@context": "https://schema.org",
  "@type": "Recipe",
  name: ROAST,
  recipeYield: "4 servings",
  prepTime: "PT15M",
  cookTime: "PT50M",
  recipeCuisine: "American",
  recipeIngredient: ["2 lb chicken thighs", "2 tablespoons olive oil", "1 1/2 cups chicken stock", "1 cup long-grain rice", "2 lemons, sliced", "4 cloves garlic, minced", "1 teaspoon dried oregano"],
  recipeInstructions: [
    {
      "@type": "HowToStep",
      text: "Preheat the oven to 400°F. Rub the chicken thighs with the olive oil, oregano and garlic, then brown them in a wide ovenproof pan over medium-high heat for 8 minutes. Lift the chicken out onto a plate. Stir the rice into the pan and toast it for 2 minutes. Pour in the chicken stock and bring it to a simmer.",
    },
    { "@type": "HowToStep", text: "Lay the lemons over the rice, sit the chicken on top and bake for 35 to 40 minutes, until the chicken reaches 165F inside." },
    { "@type": "HowToStep", text: "Rest for 5 minutes and serve." },
  ],
  nutrition: { "@type": "NutritionInformation", calories: "520 calories", proteinContent: "38 g", carbohydrateContent: "42 g", fatContent: "21 g" },
};
const html = (ld: unknown) => `<html><head><title>x</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body></body></html>`;
const PLAIN = `<html><head><title>${SCONES}</title></head><body><h1>${SCONES}</h1><p>A family favourite.</p>
<h2>Ingredients</h2><ul><li>3 cups self-raising flour</li><li>1 cup cream</li><li>1 cup lemonade</li></ul>
<h2>Method</h2><ol><li>Heat the oven to 220C.</li><li>Mix everything, pat out and cut into rounds.</li><li>Bake for 12 minutes.</li></ol></body></html>`;

test.describe("recipes", () => {
  test("save, read, cook, plan, shop and log a recipe", async ({ alice: page }) => {
    test.setTimeout(240_000);
    const headers = { Authorization: await notesReady(page) };
    const save = async (data: Record<string, unknown>) => {
      const r = await page.request.post("/api/items/k/mealplan/save", { headers, data });
      expect(r.ok(), await r.text()).toBe(true);
      return r.json();
    };
    await page.request.patch("/api/auth/me/preferences", { headers, data: { location: "Brisbane, Australia", timezone: "Australia/Brisbane" } });

    // Nobody has opened Recipes yet: the first save makes it.
    const url = `https://food.example/${stamp}/lemon-chicken`;
    const saved = await save({ url, html: html(JSON_LD) });
    expect(saved.status).toBe("saved");
    expect((await save({ url: `${url}?utm_source=mail`, html: html(JSON_LD) })).status).toBe("duplicate");
    expect((await save({ url: `https://nan.example/${stamp}`, html: PLAIN })).status).toBe("saved");

    // Read in Australian measures; the words it came with are one tap away.
    await page.goto(saved.href);
    await expect(page.getByRole("heading", { name: ROAST })).toBeVisible({ timeout: 20_000 });
    const method = page.getByRole("main").or(page.locator("body")).first();
    await expect(method.getByText(/200\s?°C/).first()).toBeVisible();
    await expect(page.getByText("910 g", { exact: false }).first()).toBeVisible();
    await shot(page, "1-recipe-desktop");
    const measures = page.getByRole("group", { name: "Measures" });
    await measures.getByText("US", { exact: true }).click();
    await expect(page.getByText(/400\s?°F/).first()).toBeVisible();
    await shot(page, "2-recipe-us");
    await measures.getByText("As written", { exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "lb chicken thighs" })).toBeVisible();
    await shot(page, "3-recipe-as-written");
    await measures.getByText("Metric", { exact: true }).click();
    expect(await scan(page, "recipe page", "main")).toEqual([]);

    // Pasted text, in the app; a repeat says so.
    await page.getByRole("button", { name: "Add recipe" }).first().click();
    await page.getByRole("button", { name: "Paste recipe text" }).click();
    await page.getByRole("textbox", { name: "Recipe text" }).fill(`${SCONES}\n\nIngredients\n3 cups flour\n\nMethod\nMix and bake at 220C for 12 minutes.`);
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await expect(page.getByText(/You already have a recipe called/)).toBeVisible({ timeout: 15_000 });
    await shot(page, "4-already-saved");
    await page.getByRole("button", { name: "Open it" }).click();
    await expect(page.getByRole("heading", { name: SCONES })).toBeVisible();

    // The week.
    await page.getByRole("tab", { name: "This week" }).or(page.getByRole("button", { name: "This week", exact: true })).first().click();
    for (const name of [ROAST, SCONES]) {
      // Next week, so it doesn't matter what day the test runs.
      if (name === ROAST) await page.getByRole("button", { name: "Next week" }).click();
      const free = page.getByRole("button", { name: /^Add dinner on/ });
      await free.nth(name === ROAST ? 0 : 1).click();
      await page.getByRole("dialog").getByRole("button", { name: new RegExp(name) }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByText(name).first()).toBeVisible();
    }
    await shot(page, "5-this-week");
    await page.getByRole("button", { name: /grocery list|groceries/i }).last().click();
    await expect(page.getByText("Chicken thigh", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/^\d+ g$/).first()).toBeVisible(); // rice and flour by weight
    await shot(page, "6-groceries");
    expect(await scan(page, "groceries", "main")).toEqual([]);

    // Macros: the recipe is a food.
    const macros = (await (await page.request.post("/api/items/open/meals", { headers })).json()).file_id as string;
    const item = await (await page.request.get(`/api/items/${macros}`, { headers })).json();
    await page.request.put(`/api/items/${macros}`, { headers, data: { data: { ...item.data, profile: { ...item.data.profile, onboarded: true } }, base_revision: item.revision } });
    await page.goto(`/apps/meals/${macros}`);
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Add from the food list" }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("searchbox", { name: "Search foods" }).fill("lemon chicken");
    await expect(sheet.getByText("Recipe", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await shot(page, "7-macros-search");
    await sheet.getByText(ROAST).first().click();
    await sheet.getByRole("button", { name: "1½", exact: true }).click();
    await expect(sheet.getByText("780", { exact: true })).toBeVisible();
    await shot(page, "8-macros-servings");
    await sheet.getByRole("button", { name: "Add", exact: true }).click();
    // The other has no nutrition: it says so instead of logging nothing.
    await sheet.getByRole("searchbox", { name: "Search foods" }).fill("plain scones");
    await sheet.getByText(SCONES).first().click();
    await expect(sheet.getByRole("button", { name: "Estimate nutrition" })).toBeVisible();
    await shot(page, "9-macros-no-nutrition");
    await page.keyboard.press("Escape");
    await expect(page.getByText("1.5 servings").first()).toBeVisible();
    await shot(page, "10-macros-diary");
  });

  test("cook mode on a phone", async ({ alice: page }) => {
    test.setTimeout(120_000);
    const headers = { Authorization: await notesReady(page) };
    const title = `Phone roast ${stamp}`;
    const r = await page.request.post("/api/items/k/mealplan/save", { headers, data: { url: `https://food.example/${stamp}/phone`, html: html({ ...JSON_LD, name: title }) } });
    const { href } = await r.json();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(href);
    await expect(page.getByRole("heading", { name: title })).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(page, "11-recipe-phone");
    await page.getByRole("button", { name: "Start cooking" }).click();
    const cook = page.getByRole("dialog", { name: `Cooking ${title}` });
    await expect(cook).toBeVisible();
    await shot(page, "12-cook-first");
    // By keyboard, and a timer from the words of a step.
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    const timer = cook.getByRole("button", { name: /min/ }).first();
    await expect(timer).toBeVisible();
    await timer.click();
    await expect(cook.getByRole("button", { name: /^Pause/ })).toBeVisible();
    await shot(page, "13-cook-timer");
    expect(await scan(page, "cook mode", "[role=dialog]")).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(cook).toHaveCount(0);
    // And in the light theme.
    await page.addInitScript(() => localStorage.setItem("promptly.theme", JSON.stringify({ state: { theme: "light" }, version: 0 })));
    await page.goto(href);
    await expect(page.getByRole("heading", { name: title })).toBeVisible({ timeout: 20_000 });
    await shot(page, "14-recipe-phone-light");
    // (The tab bar's own colour is every app's, not this page's.)
    expect((await scan(page, "recipe page, light", "main")).filter((f) => !/— \.h-16[^|]*$/.test(f))).toEqual([]);
    await page.getByRole("button", { name: "Start cooking" }).click();
    await shot(page, "15-cook-light");
    expect(await scan(page, "cook mode, light", "[role=dialog]")).toEqual([]);
  });
});
