import { describe, expect, it } from "vitest";

import { addDays } from "@/items/ui/format";

import { lastNight, moveTile, nightDays, nightOf, phasesOf, putTile, shownTiles, sleepWords, spansOf, tileOf, week } from "./glance";
import type { HealthData, Reading, WatchDay } from "./types";

const TODAY = "2026-12-30"; // a Wednesday
const LINE = { sys: 135, dia: 85, words: "the usual line in Australia", own: false, source: "", year: 2026 };
const at = (metric: string, day: string, p: Partial<Reading>): Reading => ({ id: `${metric}${day}${p.at ?? ""}`, metric, at: `${day}T07:00:00+11:00`, value: null, sys: null, dia: null, pulse: null, arm: null, position: null, context: null, bed: null, quality: null, note: "", ...p });
const file = (p: Partial<HealthData> = {}): HealthData => ({ profile: {}, settings: { weight_unit: "kg", length_unit: "cm", smoothing: 0.1, today_tiles: [] }, custom_metrics: [], goals: [], readings: [], ...p }) as unknown as HealthData;
/** A night to ``day``, from ``bed`` ("23:00" is the evening before) to ``up``. */
const night = (day: string, bed: string, up: string, h: number, more = {}): WatchDay => ({ sleep: [{ id: `n${day}`, start: `${bed < "12:00" ? day : addDays(day, -1)}T${bed}:00+11:00`, end: `${day}T${up}:00+11:00`, h, src: "w", ...more }] });
const nights = (n: number, make: (day: string, i: number) => WatchDay) => Object.fromEntries(Array.from({ length: n }, (_, i) => [addDays(TODAY, -i), make(addDays(TODAY, -i), i)]));

describe("the last night", () => {
  it("is this morning's, else yesterday's by its own name, and never an older one", () => {
    const on = (day: string) => lastNight(file({ watch: { [day]: night(day, "23:24", "06:38", 6.2) } }), TODAY);
    expect(on(TODAY)).toMatchObject({ name: "Last night", h: 6.2 });
    expect(on("2026-12-29")?.name).toBe("The night before last");
    expect(on("2026-12-28")).toBeNull();
    expect(lastNight(file(), TODAY)).toBeNull();
  });
  it("counts a nap in, and shows the times of the long one", () => {
    const w = night(TODAY, "23:24", "06:38", 6.5);
    w.sleep?.push({ id: "nap", start: `${TODAY}T13:00:00+11:00`, end: `${TODAY}T13:30:00+11:00`, h: 0.5, src: "w" });
    const n = lastNight(file({ watch: { [TODAY]: w } }), TODAY);
    expect(n?.h).toBe(7);
    expect(n?.main.id).toBe(`n${TODAY}`);
  });
  it("isn't the nap after lunch, and a night nobody recorded isn't there", () => {
    const nap: WatchDay = { sleep: [{ id: "nap", start: `${TODAY}T15:10:00+11:00`, end: `${TODAY}T16:00:00+11:00`, h: 0.8, src: "w" }] };
    const d = file({ watch: { [TODAY]: nap, "2026-12-27": night("2026-12-27", "23:00", "06:00", 7) } });
    expect(lastNight(d, TODAY)).toBeNull();
    expect(nightDays(d, TODAY)).toEqual(["2026-12-27"]);
    expect(nightOf(d, "2026-12-27", TODAY)?.name).toBe("Sunday 27 December");
    expect(nightOf(d, "2026-12-28", TODAY)).toBeNull();
  });
  it("names only the parts it has", () => {
    expect(phasesOf(at("sleep", TODAY, { deep: 60, rem: 0, light: 200, awake: 12 })).map((p) => p.id)).toEqual(["deep", "light", "awake"]);
    expect(phasesOf(at("sleep", TODAY, { value: 7 }))).toEqual([]);
  });
});

describe("nights on the clock", () => {
  it("hangs them from bed to waking, also past midnight", () => {
    const s = spansOf(file({ watch: { [TODAY]: night(TODAY, "23:00", "06:30", 7), "2026-12-29": night("2026-12-29", "01:00", "08:00", 6.8) } }), 7, TODAY);
    expect(s?.spans.map((x) => [x.from, x.to]).sort((a, b) => a[0] - b[0])).toEqual([[-1, 6.5], [1, 8]]);
    expect([s?.top, s?.bottom]).toEqual([-1, 8]);
  });
  it("doesn't, when most were only a number", () => {
    expect(spansOf(file({ readings: [at("sleep", TODAY, { value: 7 }), at("sleep", "2026-12-29", { value: 6 })] }), 7, TODAY)).toBeNull();
  });
  it("says nothing usual before there's a week of them", () => {
    const some = (n: number) => sleepWords(file({ watch: nights(n, (d) => night(d, "23:00", "06:00", 7)) }), TODAY);
    expect(some(6)).toBe("");
    expect(some(7)).toBe("Usually 7h 00m.");
  });
  it("says when the weekend is later", () => {
    const we = (d: string) => [0, 6].includes(new Date(`${d}T12:00:00`).getDay());
    expect(sleepWords(file({ watch: nights(30, (d) => night(d, we(d) ? "23:40" : "23:00", "07:00", 7)) }), TODAY)).toBe("Usually 7h 00m. You turn in about 40 minutes later at the weekend.");
  });
});

describe("a tile", () => {
  it("has no row for what was never written down", () => expect(tileOf(file(), "bp", TODAY, LINE)).toBeNull());
  it("never asks for more days", () => {
    const d = file({ readings: [at("bp", TODAY, { sys: 128, dia: 82 }), at("weight", TODAY, { value: 82.4 })], watch: { [TODAY]: { steps: { v: 4210, src: "w" } } } });
    for (const m of ["bp", "weight", "steps"]) expect(tileOf(d, m, TODAY, LINE)?.second).toBe("Today");
    expect(tileOf(d, "bp", TODAY, LINE)?.value).toBe("128/82");
  });
  it("says what's left of a goal, today only", () => {
    const goals = [{ metric: "steps", target: 8000, direction: "daily" }] as unknown as HealthData["goals"];
    const on = (day: string, v: number) => tileOf(file({ goals, watch: { [day]: { steps: { v, src: "w" } } } }), "steps", TODAY, LINE);
    expect(on(TODAY, 4210)).toMatchObject({ value: (4210).toLocaleString(), second: `${(3790).toLocaleString()} to go` });
    expect(on(TODAY, 8100)?.second).toBe("Goal reached");
    expect(on("2026-12-29", 4210)?.second).toBe("Yesterday");
  });
  it("puts what was measured asleep next to their own usual, once there is one", () => {
    const d = (n: number, v: number) => file({ watch: nights(n, (_d, i) => ({ hrv: { v: i ? 46 + (i % 3) * 3 : v, src: "w" }, skin: { v: i ? 0.1 : -0.9, src: "w" } })) });
    expect(tileOf(d(5, 20), "hrv", TODAY, LINE)).toMatchObject({ value: "20 ms", second: "Today" });
    expect(tileOf(d(20, 49), "hrv", TODAY, LINE)?.second).toBe("In your usual range");
    expect(tileOf(d(20, 30), "hrv", TODAY, LINE)?.second).toBe("Lower than your usual");
    expect(tileOf(d(20, 30), "skin", TODAY, LINE)).toMatchObject({ value: "−0.9 °C", second: "Cooler than your usual" });
  });
  it("compares a weight with the last one, by its day", () => {
    const d = (day: string, v: number) => tileOf(file({ readings: [at("weight", day, { value: v }), at("weight", TODAY, { value: 82.4 })] }), "weight", TODAY, LINE)?.second;
    expect(d("2026-12-28", 82.9)).toBe("0.5 kg less than Monday");
    expect(d("2026-12-29", 82.4)).toBe("The same as yesterday");
  });
});

it("a week always has its seven days, empty ones too", () => {
  const w = week(file({ watch: { [TODAY]: { resting_hr: { v: 58, src: "w" }, heart: { v: 70, low: 49, high: 104, src: "w" } } } }), "resting_hr", TODAY);
  expect(w).toHaveLength(7);
  expect(w[6]).toEqual({ day: TODAY, v: 58, lo: 49, hi: 104 });
  expect(w[0].v).toBeNull();
});

describe("what's on the page", () => {
  const some = (chosen: string[], hidden?: string[]) => file({ settings: { weight_unit: "kg", length_unit: "cm", smoothing: 0.1, today_tiles: chosen, hidden_tiles: hidden } as unknown as HealthData["settings"], readings: [at("weight", TODAY, { value: 80 }), at("energy", TODAY, { value: 4 }), at("water", TODAY, { value: 500 }), at("pain", "2024-01-01", { value: 2 })] });

  it("is everything there's something of, what they chose first", () => {
    expect(shownTiles(some(["bp", "energy"]), TODAY, false)).toEqual(["bp", "energy", "weight", "water"]);
    expect(shownTiles(some(["bp", "energy"]), TODAY, true)).toEqual(["bp", "energy", "weight"]); // Macros has the water
  });
  it("leaves out what was switched off, until it's on again", () => {
    const d = some(["energy"]);
    putTile(d, "weight", false);
    putTile(d, "energy", false);
    expect(shownTiles(d, TODAY, true)).toEqual([]);
    putTile(d, "weight", true);
    expect(shownTiles(d, TODAY, true)).toEqual(["weight"]);
    expect(d.settings.hidden_tiles).toEqual(["energy"]);
  });
  it("moves one past what they never chose", () => {
    const d = some(["bp", "energy"]);
    moveTile(d, "energy", 1, TODAY, true);
    expect(shownTiles(d, TODAY, true)).toEqual(["bp", "weight", "energy"]);
    moveTile(d, "bp", -1, TODAY, true);
    expect(shownTiles(d, TODAY, true)).toEqual(["bp", "weight", "energy"]);
  });
});
