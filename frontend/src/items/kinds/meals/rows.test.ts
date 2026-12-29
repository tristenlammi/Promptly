import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dayAt } from "./clock";
import { fullEntry, fullPortion, guessSlot } from "./lib";
import { addEntries, differs, foodWords, mealEntries, minutes, onDay, perServe, rowsOf, stepped, times } from "./rows";
import type { Entry, MealsData, SavedMeal, Settings } from "./types";

const slots = ["breakfast", "lunch", "dinner", "snacks"].map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1), remind_at: null }));
const s = { meal_slots: slots, energy_unit: "kcal" } as unknown as Settings;
const e = (id: string, name: string, kcal: number, more: Partial<Entry> = {}) => fullEntry({ id, name, slot: "breakfast", n: { kcal } as Entry["n"], ...more });
const breakfast: SavedMeal = {
  id: "m1", name: "Usual breakfast", slot: "breakfast", created: null,
  items: [fullPortion({ name: "Egg", amount: 2, serving_label: "1 large", grams: 100, n: { kcal: 143, protein: 12 } as Entry["n"] }), fullPortion({ name: "Sourdough toast", amount: 2, serving_label: "1 slice", grams: 80, n: { kcal: 210 } as Entry["n"] })],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 29, 12, 40));
});
afterEach(() => vi.useRealTimers());

describe("the day", () => {
  it("ends at three in the morning", () => {
    expect(dayAt(new Date(2026, 11, 30, 2, 59))).toBe("2026-12-29");
    expect(dayAt(new Date(2026, 11, 30, 3, 0))).toBe("2026-12-30");
    expect(dayAt(new Date(2027, 0, 1, 0, 5))).toBe("2026-12-31");
    vi.setSystemTime(new Date(2026, 11, 30, 1, 30));
    expect(guessSlot(slots)).toBe("snacks");
    expect(mealEntries(breakfast, 1, "snacks", "2026-12-29")[0].time).toBe("01:30");
  });

  it("is always named", () => {
    expect(onDay("2026-12-29")).toBe("today");
    expect(onDay("2026-12-28")).toBe("yesterday");
    expect(onDay("2026-12-25")).toMatch(/^on /);
    expect(onDay("2025-12-25")).toMatch(/2025/);
  });

  it("puts one in the morning after eleven at night", () => {
    expect(minutes("01:00")).toBeGreaterThan(minutes("23:00")!);
    const rows = rowsOf([e("a", "Toast", 100, { time: "01:10", slot: "snacks" }), e("b", "Pasta", 600, { time: "19:00", slot: "dinner" })], s);
    expect(rows.map((r) => r.name)).toEqual(["Pasta", "Toast"]);
  });
});

describe("lines", () => {
  it("keeps a named meal one line, with what's in it", () => {
    const made = mealEntries(breakfast, 1, "breakfast", "2026-12-29");
    const [row] = rowsOf(made.map(fullEntry), s);
    expect(row.name).toBe("Usual breakfast");
    expect(row.detail).toBe("2 eggs, 2 slices sourdough toast");
    expect(row.n.kcal).toBe(353);
    expect(row.time).toBe("12:40");
  });

  it("says when it was half", () => {
    const [row] = rowsOf(mealEntries(breakfast, 0.5, "breakfast", "2026-12-29").map(fullEntry), s);
    expect(row.detail).toBe("Half: egg, 1 slice sourdough toast");
    expect(row.scale).toBe(0.5);
    expect(perServe(row)[0].amount).toBe(2);
    expect(differs(row, breakfast)).toBe(false);
  });

  it("sees that a line was changed since", () => {
    const made = mealEntries(breakfast, 1, "breakfast", "2026-12-29").map(fullEntry);
    expect(differs(rowsOf([times(made[0], 0.5), made[1]], s)[0], breakfast)).toBe(true);
    expect(differs(rowsOf([made[0]], s)[0], breakfast)).toBe(true);
  });

  it("puts foods added one after the other together, and leaves the rest alone", () => {
    const rows = rowsOf([e("a", "Egg", 70, { time: "07:50" }), e("b", "Toast", 100, { time: "07:52" }), e("c", "Banana", 105, { time: "10:20" }), e("d", "Apple", 80, { time: "10:21", slot: "snacks" })], s);
    expect(rows.map((r) => r.name)).toEqual(["Breakfast", "Banana", "Apple"]);
    expect(rows[0].ids).toEqual(["a", "b"]);
  });

  it("shows an old day without times, meal by meal", () => {
    const rows = rowsOf([e("d", "Pasta", 600, { slot: "dinner" }), e("a", "Egg", 70), e("b", "Toast", 100)], s);
    expect(rows.map((r) => r.name)).toEqual(["Breakfast", "Pasta"]);
  });

  it("calls a guess a guess", () => {
    const [row] = rowsOf([e("a", "Burger", 520, { estimate: true, why: "a usual size" })], s);
    expect(row.guess).toBe(true);
    expect(row.detail).toBe("A guess: a usual size");
  });
});

describe("amounts", () => {
  const p = (name: string, amount: number, label = "", unit = "serving") => fullPortion({ name, amount, unit: unit as "g", serving_label: label });
  it.each([
    [p("Egg", 2, "1 large"), "2 eggs"],
    [p("Banana", 1, "1 medium"), "banana"],
    [p("Banana", 0.5, "1 medium"), "½ banana"],
    [p("Sourdough toast", 2, "1 slice"), "2 slices sourdough toast"],
    [p("Flat white", 1, "1 cup (240 ml)"), "1 cup flat white"],
    [p("Chicken breast", 150, "", "g"), "150 g chicken breast"],
    [p("Rice", 1.5, "", "cup"), "1½ cups rice"],
    [p("Almonds", 1, "10 nuts"), "10 almonds"],
    [{ ...p("Milk, whole (3.25%)", 1, "1 cup"), food_ref: "b:x" }, "1 cup milk"],
    [{ ...p("Egg, hard-boiled", 2, "1 large"), food_ref: "b:x" }, "2 hard-boiled eggs"],
    [{ ...p("Latte / flat white / cappuccino (whole milk)", 1, "flat white"), food_ref: "b:x" }, "flat white"],
  ])("%o reads %s", (x, words) => expect(foodWords(x)).toBe(words));

  it("steps by what makes sense and never to nothing", () => {
    expect(stepped(p("Egg", 2, "1 large"), 1)).toBe(3);
    expect(stepped(p("Egg", 1, "1 large"), -1)).toBe(0.5);
    expect(stepped(p("Egg", 0.5, "1 large"), -1)).toBe(0.25);
    expect(stepped(p("Rice", 150, "", "g"), 1)).toBe(175);
  });

  it("adds a replayed change only once", () => {
    const d = { days: {}, settings: s } as unknown as MealsData;
    const made = mealEntries(breakfast, 1, "breakfast", "2026-12-29");
    addEntries(d, "2026-12-29", made);
    addEntries(d, "2026-12-29", made);
    expect(d.days["2026-12-29"].entries).toHaveLength(2);
  });
});
