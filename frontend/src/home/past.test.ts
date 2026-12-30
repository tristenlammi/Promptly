import { describe, expect, it } from "vitest";

import type { HomeEntity, Past } from "@/api/home";

import { average, leastSpan, numberWords, onWords, pastKind, shortWords, spansFor, withNow } from "./past";

const e = (over: Partial<HomeEntity>): HomeEntity => ({ id: "sensor.t", box_id: "b", domain: "sensor", name: "Garage", state: "27.3", unit: "°C", cls: "temperature", online: true, can_switch: false, careful: false, ...over });
const H = 3600;
const past = (over: Partial<Past> = {}): Past => ({ kind: "line", range: "day", start: 0, end: 24 * H, from: 0, step: 0, points: [[0, 20], [12 * H, 24]], low: [0, 20], high: [12 * H, 24], ...over });

describe("what a device's graph is", () => {
  it("a line for a number, bars for a meter, a strip for on and off, and nothing for the rest", () => {
    expect(pastKind(e({}))).toBe("line");
    expect(pastKind(e({ cls: "energy", unit: "kWh", tot: true }))).toBe("bars");
    expect(pastKind(e({ domain: "light", state: "on" }))).toBe("steps");
    expect(pastKind(e({ domain: "climate", x: { cur: 21 } }))).toBe("line");
    expect(pastKind(e({ state: "washing", unit: undefined }))).toBeNull();
    expect(pastKind(e({ domain: "scene", state: "" }))).toBeNull();
    expect(spansFor(e({}))).toEqual(["day", "week", "month"]);
    expect(spansFor(e({ domain: "lock", state: "locked" }))).toEqual(["day", "week"]);
  });

  it("says its values the way the card does", () => {
    expect(numberWords(e({}), 21.44)).toBe("21.4°");
    expect(numberWords(e({ cls: "humidity", unit: "%" }), 52.4)).toBe("52%");
    expect(numberWords(e({ cls: "power", unit: "W" }), 640.4)).toBe("640 W");
    expect(onWords(e({ domain: "lock" }))).toEqual(["Unlocked", "Locked"]);
    expect(onWords(e({ domain: "cover", cls: "garage" }))).toEqual(["Open", "Closed"]);
  });

  it("doesn't make a mountain of a fifth of a degree", () => {
    expect(leastSpan(e({}))).toBe(3);
    expect(leastSpan(e({ cls: "humidity", unit: "%" }))).toBe(12);
  });
});

describe("a day of it", () => {
  it("ends with what the device says now, also when that is the highest yet", () => {
    const now = withNow(e({}), past());
    expect(now.points[now.points.length - 1]).toEqual([24 * H, 27.3]);
    expect(now.high).toEqual([24 * H, 27.3]);
    expect(now.low).toEqual([0, 20]);
    // Not for a week's averages, nor from one that is away.
    expect(withNow(e({}), past({ range: "week" })).points).toHaveLength(2);
    expect(withNow(e({ online: false }), past()).points).toHaveLength(2);
  });

  it("averages by how long each value held, and leaves gaps out", () => {
    expect(average(past())).toBe(22);
    expect(average(past({ points: [[0, 20], [6 * H, null], [18 * H, 30]] }))).toBe(25);
    expect(average(past({ points: [] }))).toBeNull();
  });

  it("says how far back it goes when that is less than was asked", () => {
    expect(shortWords(past())).toBe("");
    expect(shortWords(past({ from: 20 * H }))).toBe("It goes back 4 hours so far.");
    expect(shortWords(past({ range: "month", end: 30 * 24 * H, from: 27 * 24 * H }))).toBe("It goes back 3 days so far.");
    expect(shortWords(past({ from: null }))).toBe("");
  });
});
