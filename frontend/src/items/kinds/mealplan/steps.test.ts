import { describe, expect, it } from "vitest";

import { cookSteps, sentences, splitStep, takeHeading } from "./steps";

const PARA =
  "Preheat the oven to 350°F and grease a 9-inch pan. Cream the butter and sugar until pale and fluffy, about 3 minutes. Beat in the eggs one at a time. Don't rush this part. Fold in the flour in three additions, alternating with the milk. Scrape the batter into the pan and smooth the top. Bake for 35 minutes, or until a skewer comes out clean. Cool in the pan for 10 minutes, then turn out onto a rack.";

const ing = (id: string, item: string, group = "") => ({ id, qty: 1, qty_max: null, unit: "", item, note: "", optional: false, group, aisle: "" });
const uses = (steps: string[], ...items: ReturnType<typeof ing>[]) => cookSteps({ steps, ingredients: items }).map((s) => s.uses.map((u) => u.id));

describe("splitting", () => {
  it("splits a wall of text and keeps every word in order", () => {
    const got = splitStep(PARA);
    expect(got.length).toBeGreaterThan(2);
    expect(got.join(" ")).toBe(PARA);
    for (const s of got) expect(s.length).toBeLessThanOrEqual(260);
    // "Don't rush this part" stays with what it's about.
    expect(got.some((s) => s.startsWith("Don't"))).toBe(false);
  });
  it("leaves a normal step alone", () => {
    const s = "Heat the oil. Add the onion and cook for 5 minutes. Stir in the garlic.";
    expect(splitStep(s)).toEqual([s]);
  });
  it("isn't fooled by dots that don't end a sentence", () => {
    expect(sentences("Add 2 tbsp. oil and 1.5 cups stock. Cook approx. 10 min. Serve.")).toEqual(["Add 2 tbsp. oil and 1.5 cups stock.", "Cook approx. 10 min.", "Serve."]);
  });
  it("splits lines pasted as one step", () => {
    expect(splitStep("Mix.\nBake.\n\nServe.")).toEqual(["Mix.", "Bake.", "Serve."]);
  });
  it("a long single sentence stays whole", () => {
    const s = `Stir ${"and stir ".repeat(60)}until done.`;
    expect(splitStep(s)).toEqual([s]);
  });
});

describe("headings", () => {
  it("pulls a section name out", () => {
    expect(takeHeading("For the sauce: Heat the oil.")).toEqual(["For the sauce", "Heat the oil."]);
    expect(takeHeading("Make the dough: Mix it.")).toEqual(["Make the dough", "Mix it."]);
  });
  it("not from a tip, a time or a list", () => {
    for (const s of ["Tip: Use a big pot.", "Note: This freezes.", "Add the spices: cumin, salt and chilli.", "Heat the oil. Then: Stir."]) expect(takeHeading(s)).toEqual(["", s]);
  });
});

describe("ingredients in a step", () => {
  it("matches the name, not any long word", () => {
    expect(uses(["Fry the onions in the olive oil.", "Add the chicken stock."], ing("a", "large onion"), ing("b", "olive oil"), ing("c", "chicken thighs"), ing("d", "chicken stock"))).toEqual([["a", "b"], ["d"]]);
  });
  it("doesn't guess between two of a kind", () => {
    expect(uses(["Heat the oil.", "Drizzle with sesame oil."], ing("a", "olive oil"), ing("b", "sesame oil"))).toEqual([[], ["b"]]);
  });
  it("garlic powder isn't garlic", () => {
    expect(uses(["Add the garlic powder.", "Add the garlic."], ing("a", "garlic"))).toEqual([[], ["a"]]);
  });
  it("the section picks between two lots of butter", () => {
    const got = uses(["Base: Melt the butter.", "Icing: Beat the butter.", "Chill."], ing("a", "butter", "Base"), ing("b", "butter", "Icing"));
    expect(got).toEqual([["a"], ["b"], []]);
    expect(uses(["Melt the butter."], ing("a", "butter", "Base"), ing("b", "butter", "Icing"))).toEqual([[]]);
  });
  it("says when an ingredient comes back", () => {
    const [one, two] = cookSteps({ steps: ["Add half the butter.", "Add the rest of the butter."], ingredients: [ing("a", "butter")] });
    expect(one.uses).toEqual([{ id: "a", again: false, total: true }]);
    expect(two.uses).toEqual([{ id: "a", again: true, total: true }]);
  });
  it("plural and singular meet", () => {
    expect(uses(["Slice the potatoes and tomatoes."], ing("a", "potato"), ing("b", "ripe tomato"))).toEqual([["a", "b"]]);
  });
});
