import { describe, expect, it } from "vitest";

import { BASES, DRINKS, FOODS } from "./art";
import { compose } from "./compose";
import { drawn, everyArt, everyName } from "./names";

const plate = (...foods: string[]) => compose(foods.map((name) => ({ name })));

describe("plates", () => {
  it("has a drawing for every name", () => {
    for (const a of everyArt()) {
      if (a === "-") continue;
      const has = a.startsWith("b:") ? BASES[a.slice(2)] : a.startsWith("d:") ? DRINKS[a.slice(2)] : FOODS[a];
      expect(has, a).toBeTruthy();
    }
    const used = new Set(everyArt());
    for (const a of Object.keys(FOODS)) if (!["cornflakes", "bananaslices"].includes(a)) expect(used.has(a), a).toBe(true);
    for (const n of everyName()) expect(drawn(n).length, n).toBeGreaterThan(0);
  });

  it.each([
    ["Blueberry muffin", "muffin"],
    ["Chicken breast, skinless, cooked", "chicken"],
    ["Milk, reduced fat (2%)", "d:milk"],
    ["Latte / flat white / cappuccino (whole milk)", "d:whitecoffee"],
    ["Eggs, scrambled (with milk)", "scrambled"],
    ["Sweet potato, baked", "sweetpotato"],
    ["Shrimp / prawns, cooked", "prawns"],
    ["Peanut butter", "peanutbutter"],
    ["Grandma's apple pie", "appletart"],
    ["Coles sourdough toast", "toast"],
    ["Crispy chicken burger", "burger"],
    ["Tomato soup", "b:tomatosoup"],
    ["Crème fraîche", "cream"],
  ])("%s is drawn as %s", (name, art) => expect(drawn(name)).toEqual([art]));

  it("draws each food of a list", () => {
    expect(drawn("Chicken, rice and broccoli")).toEqual(["chicken", "rice", "broccoli"]);
    expect(drawn("Toast with butter")).toEqual(["toast", "butter"]);
    expect(drawn("Fish and chips")).toEqual(["crumbed", "fries", "lemon"]);
    expect(drawn("Snorgleblat")).toEqual([]);
  });

  it("never puts what was typed into the drawing", () => {
    expect(plate('<img src=x onerror="alert(1)">')).not.toMatch(/img|onerror/);
  });

  it("gives different meals different plates", () => {
    const meals = [["Egg", "Toast"], ["Egg", "Bacon"], ["Yoghurt", "Granola"], ["Yoghurt", "Blueberries"], ["Salmon", "Rice"], ["Salmon", "Potato"], ["Snorgleblat"], ["Quibberoo"], ["Flat white"], ["Tea"], ["Chicken curry"], ["Dal"], ["Pumpkin soup"], ["Tomato soup"], []];
    expect(new Set(meals.map((m) => plate(...m))).size).toBe(meals.length);
  });

  it("copes with a very full plate", () => {
    const full = plate(...everyName().slice(0, 120));
    expect(full.length).toBeGreaterThan(500);
    expect(full).not.toMatch(/undefined|NaN/);
  });
});
