import { describe, expect, it } from "vitest";

import { areaFor, convertIngredient, convertText, countryOf, gramsPerMl, inSystem, isLiquid, sourceArea, writtenLine, type Source } from "./area";
import { ingredientText } from "./units";

const AU = areaFor({ location: "Brisbane, Australia" });
const GB = areaFor({ timezone: "Europe/London" });
const US = areaFor({ timezone: "America/Chicago" });
const ANY = areaFor({});
const none: Source = { system: null, country: null, cup: null, tbsp: null, tsp: null };
const usa = sourceArea({ source_url: "https://www.allrecipes.com/recipe/1", steps: [], ingredients: [] });
const aus = sourceArea({ source_url: "https://www.taste.com.au/r/1", steps: [], ingredients: [] });

const ing = (qty: number | null, unit: string, item: string, more: object = {}) => ({ id: "i1", qty, qty_max: null as number | null, unit, item, note: "", optional: false, group: "", aisle: "", ...more });
const line = (i: ReturnType<typeof ing>, a = AU, s = usa, factor = 1) => ingredientText(convertIngredient(i, factor, a, s));

describe("whose kitchen", () => {
  it("reads the country from the place, then the time zone", () => {
    expect(countryOf("Sydney, New South Wales, Australia")).toBe("AU");
    expect(countryOf("Sydney, New South Wales", "Australia/Sydney")).toBe("AU");
    expect(countryOf("London, UK", "Australia/Sydney")).toBe("GB");
    expect(countryOf("", "America/Denver")).toBe("US");
    expect(countryOf("", "America/Toronto")).toBe("CA");
    expect(countryOf("", "America/Sao_Paulo")).toBeNull();
    expect(countryOf("", "Europe/Paris")).toBeNull();
  });
  it("gives each its cups and spoons", () => {
    expect(AU).toMatchObject({ system: "metric", cup: 250, tbsp: 20, tsp: 5, fan: true, gas: false });
    expect(GB).toMatchObject({ system: "metric", tbsp: 15, gas: true });
    expect(US).toMatchObject({ system: "imperial", country: "US", fan: false });
    expect(Math.round(US.cup)).toBe(237);
    expect(ANY).toMatchObject({ system: "metric", cup: 250, tbsp: 15 });
  });
  it("what the person chose beats where they are", () => {
    expect(areaFor({ units: "metric", timezone: "America/Chicago" })).toMatchObject({ system: "metric", cup: 250, fan: false });
    expect(areaFor({ units: "imperial", location: "Perth, Australia" })).toMatchObject({ system: "imperial", tbsp: 20 });
    expect(inSystem(US, "metric").system).toBe("metric");
  });
});

describe("whose recipe", () => {
  const at = (url: string, steps: string[] = [], ings: { unit: string; item: string; note: string }[] = []) => sourceArea({ source_url: url, steps, ingredients: ings });
  it("goes by the site, then the recipe's own units and words", () => {
    expect(at("https://www.bbcgoodfood.com/x").country).toBe("GB");
    expect(at("https://cooking.nytimes.com/x").country).toBe("US");
    expect(at("https://blog.example.com/x", ["Bake at 350°F."]).country).toBe("US");
    expect(at("https://blog.example.com/x", ["Bake at 180°C (350°F)."])).toMatchObject({ country: null, system: null });
    expect(at("", ["Mix."], [{ unit: "lb", item: "beef", note: "" }]).country).toBe("US");
    expect(at("", ["Mix."], [{ unit: "g", item: "beef", note: "" }])).toMatchObject({ country: null, system: "metric" });
    expect(at("", ["Mix."], [{ unit: "cup", item: "plain flour", note: "" }]).country).toBeNull();
    expect(at("not a link", [])).toEqual(none);
  });
});

/* [text, Australian reader, American reader] — "" = unchanged */
const HEAT: [string, string, string][] = [
  ["Bake at 350°F for 30 minutes.", "Bake at 180°C (160°C fan) for 30 minutes.", ""],
  ["Bake at 350F for 30 minutes.", "Bake at 180°C (160°C fan) for 30 minutes.", "Bake at 350°F for 30 minutes."],
  ["Bake at 350 F.", "Bake at 180°C (160°C fan).", "Bake at 350°F."],
  ["Preheat oven to 350 degrees F.", "Preheat oven to 180°C (160°C fan).", "Preheat oven to 350°F."],
  ["Preheat the oven to 425 degrees Fahrenheit.", "Preheat the oven to 220°C (200°C fan).", "Preheat the oven to 425°F."],
  ["Preheat oven to 180°C.", "Preheat oven to 180°C (160°C fan).", "Preheat oven to 350°F."],
  ["Preheat oven to 200C.", "Preheat oven to 200°C (180°C fan).", "Preheat oven to 400°F."],
  ["Heat the oven to 180–200°C.", "Heat the oven to 180–200°C (160–180°C fan).", "Heat the oven to 350–400°F."],
  ["Heat the oven to 180-200C.", "Heat the oven to 180–200°C (160–180°C fan).", "Heat the oven to 350–400°F."],
  ["Roast at 400°F–425°F.", "Roast at 200–220°C (180–200°C fan).", "Roast at 400–425°F."],
  ["Heat oven to 200C/180C fan/gas 6.", "Heat oven to 200°C (180°C fan).", "Heat oven to 400°F."],
  ["Heat oven to 200C/180C fan/gas mark 6 and line a tin.", "Heat oven to 200°C (180°C fan) and line a tin.", "Heat oven to 400°F and line a tin."],
  ["Heat oven to 160C fan.", "Heat oven to 180°C (160°C fan).", "Heat oven to 350°F."],
  ["Preheat oven to 180°C fan-forced.", "Preheat oven to 200°C (180°C fan).", "Preheat oven to 400°F."],
  ["Preheat oven to 200°C (180°C fan-forced).", "Preheat oven to 200°C (180°C fan).", "Preheat oven to 400°F."],
  ["Preheat the oven to 350°F (180°C).", "Preheat the oven to 180°C (160°C fan).", "Preheat the oven to 350°F."],
  ["Preheat the oven to 350°F (175°C).", "Preheat the oven to 175°C (155°C fan).", "Preheat the oven to 350°F."],
  ["Preheat oven to 350°F/177°C.", "Preheat oven to 177°C (157°C fan).", "Preheat oven to 350°F."],
  ["Put in a hot oven (400°F) for an hour.", "Put in a hot oven (200°C / 180°C fan) for an hour.", ""],
  ["Bake at gas mark 4 for an hour.", "Bake at 180°C (160°C fan) for an hour.", "Bake at 350°F for an hour."],
  ["Bake at 325°F convection.", "Bake at 180°C (160°C fan).", "Bake at 350°F (325°F convection)."],
  ["Bake at 350 degrees for 20 minutes.", "Bake at 180°C (160°C fan) for 20 minutes.", "Bake at 350°F for 20 minutes."],
  ["Preheat the oven to 375.", "Preheat the oven to 190°C (170°C fan).", "Preheat the oven to 375°F."],
  ["Bake in a 350-degree oven.", "Bake in a 180°C (160°C fan) oven.", "Bake in a 350°F oven."],
  // Not an oven: no fan setting, and the exact figure.
  ["Cook until the internal temperature reaches 165°F.", "Cook until the internal temperature reaches 74°C.", ""],
  ["Roast until a thermometer reads 145°F.", "Roast until a thermometer reads 63°C.", ""],
  ["Roast at 400°F until a thermometer reads 165°F.", "Roast at 200°C (180°C fan) until a thermometer reads 74°C.", ""],
  ["Heat the oil to 350°F in a deep pot.", "Heat the oil to 175°C in a deep pot.", ""],
  ["Cook to 74°C inside.", "", "Cook to 165°F inside."],
  ["Air fry in the air fryer at 400°F for 10 minutes.", "Air fry in the air fryer at 200°C for 10 minutes.", ""],
  ["Keep the fridge at 4°C.", "", "Keep the fridge at 39°F."],
];

describe("temperatures", () => {
  it.each(HEAT)("%s", (text, au, us) => {
    expect(convertText(text, AU, none)).toBe(au || text);
    expect(convertText(text, US, none)).toBe(us || text);
  });
  it("adds the gas mark in the UK", () => {
    expect(convertText("Bake at 350°F.", GB, usa)).toBe("Bake at 180°C (160°C fan, gas mark 4).");
    expect(convertText("Bake at 180–200°C.", GB, none)).toBe("Bake at 180–200°C (160–180°C fan).");
  });
  it("as written is as written", () => {
    for (const [t] of HEAT) expect(convertText(t, null, usa)).toBe(t);
  });
  it("low bare numbers go by where the recipe is from", () => {
    expect(convertText("Preheat oven to 180.", AU, none)).toBe("Preheat oven to 180°C (160°C fan).");
    expect(convertText("Preheat oven to 250.", AU, usa)).toBe("Preheat oven to 120°C (100°C fan).");
    expect(convertText("Preheat oven to 250.", AU, none)).toBe("Preheat oven to 250."); // could be either: leave it
  });
});

const LEAVE = [
  "Weigh out 350 g of pasta.",
  "My grandmother wrote this in 1965.",
  "This won the 2019 fair.",
  "Use a Breville BOV860 oven.",
  "In a Smart Oven model 350F, bake until done.",
  "The BOV-450F fits a 30 cm pizza.",
  "Bake for 350 minutes.",
  "Rotate the pan 180 degrees halfway through.",
  "Serves 350.",
  "Simmer for 20-25 minutes, stirring every 5.",
  "Cut into 12 pieces and divide among 12 cups.",
  "Fill 12 muffin cups.",
  "Bake for 1 hour 15 minutes.",
  "Use 2 cans of tomatoes.",
  "Season with salt & pepper; rest 10 min.",
  "Freeze at -18°C.",
  "Take 1 c and 2 f.",
  "Bake 1 pound cake.",
  "Add half a cup of milk.",
  "Dial 0800 350 200.",
];
describe("numbers that aren't temperatures or measures", () => {
  it.each(LEAVE)("%s", (t) => {
    expect(convertText(t, AU, usa)).toBe(t);
  });
  it("metric amounts stay put for a metric reader", () => {
    const t = "Add 350 g flour, 250ml milk and 1.5 l stock to a 23 cm tin.";
    expect(convertText(t, AU, none)).toBe(t);
  });
  it("US amounts stay put for a US reader", () => {
    const t = "Add 2 cups flour, 1 tbsp oil and 8 oz cheese to a 9-inch pan.";
    expect(convertText(t, US, usa)).toBe(t);
  });
});

describe("measures in a step", () => {
  const cases: [string, string][] = [
    ["Whisk in 2 cups of the warm milk.", "Whisk in 470 ml of the warm milk."],
    ["Add 1 cup water and stir.", "Add 240 ml water and stir."],
    ["Add 1/2 cup water.", "Add 120 ml water."],
    ["Stir in 1 ½ cups all-purpose flour.", "Stir in 180 g all-purpose flour."],
    ["Add 2 cups spinach.", "Add 2 cups spinach."],
    ["Brown 1 lb ground beef.", "Brown 450 g ground beef."],
    ["Brown 1-2 pounds beef.", "Brown 450–910 g beef."],
    ["Add 8 oz milk.", "Add 240 ml milk."],
    ["Add 8 oz. cheddar.", "Add 225 g cheddar."],
    ["Reserve 1 cup (240 ml) pasta water.", "Reserve 1 cup (240 ml) pasta water."],
    ["Add 1 tbsp oil.", "Add 3 tsp oil."],
    ["Add 2 tablespoons oil.", "Add 1 ½ tbsp oil."],
    ["Add 1 tsp salt.", "Add 1 tsp salt."],
    ["Grease a 9-inch round pan.", "Grease a 23 cm round pan."],
    ["Grease a 9x13-inch pan.", "Grease a 23 × 33 cm pan."],
    ["Roll to 1/4 inch thick.", "Roll to 6 mm thick."],
    ["Use a 12-oz can.", "Use a 340 g can."],
  ];
  it.each(cases)("%s", (from, to) => expect(convertText(from, AU, usa)).toBe(to));
  it("the other way for an American", () => {
    expect(convertText("Add 250 ml milk and 500 g beef to a 23 cm tin.", US, aus)).toBe("Add 1 cup milk and 1 lb beef to a 9 inch tin.");
    expect(convertText("Add 1 tbsp oil.", US, aus)).toBe("Add 4 tsp oil.");
  });
});

describe("ingredients", () => {
  const cases: [ReturnType<typeof ing>, string][] = [
    [ing(2, "cup", "all-purpose flour"), "240 g all-purpose flour"],
    [ing(0.5, "cup", "unsalted butter"), "115 g unsalted butter"],
    [ing(1, "stick", "butter"), "115 g butter"],
    [ing(1, "cup", "milk"), "240 ml milk"],
    [ing(4, "cup", "chicken broth"), "950 ml chicken broth"],
    [ing(5, "cup", "water"), "1.2 l water"],
    [ing(1, "cup", "cherry tomatoes"), "1 cup cherry tomatoes"],
    [ing(1, "cup", "grated cheddar"), "1 cup grated cheddar"],
    [ing(1, "cup", "butter beans"), "1 cup butter beans"],
    [ing(1, "cup", "almond flour"), "95 g almond flour"],
    [ing(1, "cup", "brown sugar"), "215 g brown sugar"],
    [ing(1.5, "lb", "chicken thighs"), "680 g chicken thighs"],
    [ing(1, "tbsp", "olive oil"), "3 tsp olive oil"],
    [ing(2, "tbsp", "soy sauce"), "1 ½ tbsp soy sauce"],
    [ing(1, "tsp", "salt"), "1 tsp salt"],
    [ing(3, "clove", "garlic"), "3 cloves garlic"],
    [ing(2, "", "eggs"), "2 eggs"],
    [ing(null, "", "salt"), "salt"],
    [ing(1, "can", "black beans", { note: "14 oz can, drained" }), "1 can black beans, 400 g can, drained"],
    [ing(1.5, "cup", "plain flour", { note: "200 g, sifted" }), "200 g plain flour, sifted"],
    [ing(1, "cup", "stock", { qty_max: 2 }), "240–470 ml stock"],
    [ing(1, "pint", "strawberries"), "2 cups strawberries"],
  ];
  it.each(cases)("$item", (i, want) => expect(line(i)).toBe(want));

  it("scales, then converts", () => {
    expect(line(ing(2, "cup", "flour"), AU, usa, 2)).toBe("480 g flour");
    expect(line(ing(1.5, "cup", "plain flour", { note: "200 g" }), AU, usa, 2)).toBe("400 g plain flour");
  });
  it("an Australian recipe reads the same to an Australian", () => {
    for (const i of [ing(1, "tbsp", "oil"), ing(1, "cup", "plain flour"), ing(250, "g", "butter"), ing(2, "cup", "milk")]) expect(convertIngredient(i, 1, AU, aus)).toEqual(i);
  });
  it("a recipe that doesn't say where it's from keeps its cups and spoons", () => {
    for (const i of [ing(1, "tbsp", "oil"), ing(1, "cup", "plain flour")]) expect(convertIngredient(i, 1, AU, none)).toEqual(i);
  });
  it("for an American", () => {
    expect(line(ing(250, "g", "plain flour"), US, aus)).toBe("2 cups plain flour");
    expect(line(ing(100, "g", "butter"), US, aus)).toBe("7 tbsp butter");
    expect(line(ing(500, "g", "beef mince"), US, aus)).toBe("1 lb beef mince");
    expect(line(ing(20, "g", "ginger"), US, aus)).toBe("¾ oz ginger");
    expect(line(ing(5, "g", "saffron"), US, aus)).toBe("5 g saffron");
    expect(line(ing(7, "g", "dried yeast"), US, aus)).toBe("2 ½ tsp dried yeast");
    expect(line(ing(1, "tbsp", "oil"), US, aus)).toBe("4 tsp oil");
    expect(line(ing(300, "ml", "milk"), US, aus)).toBe("1 ¼ cups milk");
  });
  it("never touches what's saved", () => {
    const i = Object.freeze(ing(2, "cup", "flour", { note: "sifted" }));
    convertIngredient(i, 3, AU, usa);
    expect(i).toEqual(ing(2, "cup", "flour", { note: "sifted" }));
  });
  it("as written gives the recipe's own line, unless it has been changed since", () => {
    const i = ing(1.5, "cup", "plain flour", { note: "200 g, sifted", text: "1½ cups (200g) plain flour, sifted" });
    expect(writtenLine(i)).toBe("1½ cups (200g) plain flour, sifted");
    expect(writtenLine({ ...i, qty: 2 })).toBeNull();
    expect(writtenLine({ ...i, item: "spelt flour" })).toBeNull();
    expect(writtenLine({ ...i, text: "" })).toBeNull();
  });
});

describe("foods", () => {
  it("knows a liquid from a look-alike", () => {
    for (const x of ["milk", "warm water", "chicken stock", "extra virgin olive oil", "dry white wine", "lemon juice", "coconut milk"]) expect([x, isLiquid(x)]).toEqual([x, true]);
    for (const x of ["milk powder", "tomato paste", "sour cream", "milk chocolate", "stock cube", "oily fish", "cream cheese", "watermelon"]) expect([x, isLiquid(x)]).toEqual([x, false]);
  });
  it("only weighs what it's sure of", () => {
    for (const x of ["rice flour noodles", "flour tortillas", "apple butter", "coconut sugar", "sugar snap peas", "rice vinegar"]) expect([x, gramsPerMl(x)]).toEqual([x, null]);
    expect(gramsPerMl("cold unsalted butter, cubed")).toBeCloseTo(0.96, 1);
  });
});
