import { describe, expect, it } from "vitest";

import { defaultPortionText, isRecipeRef, portionOf, portionText, recipeAsLogged, scaleTotals, searchFoods, zero } from "./lib";
import type { Food } from "./types";

const dal: Food = {
  id: "r:0123456789ab:r1",
  name: "Red lentil dal",
  brand: "",
  barcode: null,
  servings: [],
  default_serving: null,
  per100: { ...zero(), kcal: 320, protein: 18 },
  liquid: false,
  source: "recipe",
  recipe: { known: true, servings: 4, image_url: "", href: "/apps/mealplan/f?tab=recipes&recipe=r1", from: "", can_edit: true },
};

describe("a recipe as a food", () => {
  it("is measured in servings, with no made-up grams", () => {
    const p = portionOf(dal, 1.5, "serving", null);
    expect(p).toMatchObject({ food_ref: dal.id, amount: 1.5, unit: "serving", grams: null, estimate: false });
    expect(p.n.kcal).toBe(480);
    expect(portionOf(dal, 0.5, "g", null).n.kcal).toBe(160); // whatever it's asked in, it's servings
    expect(portionText(p)).toBe("1.5 servings");
    expect(defaultPortionText(dal)).toBe("1 serving · 320 kcal");
  });

  it("says when the nutrition isn't known, and whose it is", () => {
    expect(defaultPortionText({ ...dal, recipe: { ...dal.recipe!, known: false, from: "Mum's recipes" } })).toBe("No nutrition yet · Mum's recipes");
  });

  it("turns up in search", () => {
    expect(searchFoods([dal], "lentil", new Set())).toEqual([dal]);
    expect(isRecipeRef(dal.id)).toBe(true);
    expect(isRecipeRef("b:egg")).toBe(false);
  });

  it("is changed later by the numbers it was logged with", () => {
    const logged = portionOf(dal, 2, "serving", null);
    const again = recipeAsLogged({ ...logged, n: scaleTotals(logged.n, 1 / 2) });
    expect(portionOf(again, 3, "serving", null).n.kcal).toBe(960);
  });
});
