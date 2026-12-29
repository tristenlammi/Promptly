import { describe, expect, it } from "vitest";

import { fullEntry } from "./lib";
import { lineAmount, lineKcal, lineName, stepLine, whyOf } from "./Lines";
import type { BoxLine, Entry, MealsData } from "./types";
import { weekOf, weekWords } from "./week";

const day = (kcal: number, more: Partial<Entry["n"]> = {}) => ({ entries: [fullEntry({ id: `e${kcal}`, name: "Food", slot: "lunch", n: { kcal, protein: 100, fibre: 30, ...more } as Entry["n"] })], water_ml: 0, note: "" });
const file = (days: Record<string, ReturnType<typeof day> & { complete?: boolean }>, more: object = {}) =>
  ({ days, targets: { kcal: 2000, protein: 100, carbs: 200, fat: 70, fibre: 30 }, settings: { energy_unit: "kcal", meal_slots: [] }, profile: { sex: "female" }, ...more }) as unknown as MealsData;
const TODAY = "2026-12-29";

describe("the week in words", () => {
  const words = (f: MealsData) => {
    const w = weekWords(weekOf(f, TODAY), f);
    return [w.first, w.rest, w.care].filter(Boolean).join(" ");
  };

  it("starts with what a day was like", () => {
    const f = file({ "2026-12-26": day(1800), "2026-12-27": day(1700), "2026-12-28": day(1750) });
    expect(words(f)).toBe("About 1,750 calories a day, 250 under your target. Protein is where you want it.");
  });

  it("names the one thing to watch", () => {
    const f = file({ "2026-12-26": day(2000, { fibre: 12 }), "2026-12-27": day(2010, { fibre: 12 }), "2026-12-28": day(1990, { fibre: 12 }) });
    expect(words(f)).toBe("About 2,000 calories a day, right around your target. Fibre is the one to watch: 12\u00a0g of 30.");
  });

  it("leaves today out while it's still being eaten, unless it's done", () => {
    const days = { "2026-12-26": day(2000), "2026-12-27": day(2000), "2026-12-28": day(2000), [TODAY]: day(400) };
    expect(weekOf(file(days), TODAY).avg!.kcal).toBe(2000);
    expect(weekOf(file({ ...days, [TODAY]: { ...day(400), complete: true } }), TODAY).avg!.kcal).toBe(1600);
  });

  it("doesn't draw a week from two days, or from none", () => {
    expect(words(file({ "2026-12-28": day(2100) }))).toBe("About 2,100 calories a day, from one day so far. After a few more this says how your week goes.");
    expect(words(file({}))).toMatch(/^Nothing written down this week yet\./);
  });

  it("is plain and kind about a very low week, and never cheers for it", () => {
    const said = words(file({ "2026-12-26": day(700), "2026-12-27": day(800), "2026-12-28": day(750) }));
    expect(said).toMatch(/talk to a doctor or dietitian/);
    expect(said).not.toMatch(/great|good|well done|bad/i);
  });
});

describe("a line in the box", () => {
  const line = (more: Partial<BoxLine>) => ({ name: "Egg, whole", what: "1 large", one: { kcal: 72 }, count: 2, step: 1, log: { food_id: "b:egg" }, source: "food", guess: false, why: "", ...more }) as unknown as BoxLine;

  it("says how many and counts along", () => {
    expect([lineName(line({})), lineAmount(line({})), lineKcal(line({}))]).toEqual(["Egg", "2 large", 144]);
    expect(lineKcal(stepLine(line({}), 1))).toBe(216);
  });

  it("goes down to a half, and never to nothing or below", () => {
    let l = line({ count: 1 });
    for (let i = 0; i < 5; i++) l = stepLine(l, -1);
    expect(l.count).toBe(0.5);
  });

  it("says when it's a guess, and why", () => {
    expect(whyOf(line({ guess: true, why: "usual size burger" }))).toBe("a guess: usual size burger");
    expect(whyOf(line({ guess: true }))).toBe("a guess");
    expect(whyOf(line({}))).toBe("");
  });
});
