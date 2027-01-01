import { describe, expect, it } from "vitest";

import { blocksOf, nearest, nightMarks, pieces, stretches } from "./through";
import type { HealthData } from "./types";

describe("a night as it went", () => {
  it("leaves out what nobody knows, and draws no line over it", () => {
    const { blocks, total } = blocksOf([["light", 600], ["deep", 1200], ["gap", 600], ["light", 1800], ["rem", 0]]);
    expect(total).toBe(70);
    expect(blocks).toEqual([
      { id: "light", from: 0, to: 10, joined: false },
      { id: "deep", from: 10, to: 30, joined: true },
      { id: "light", from: 40, to: 70, joined: false },
    ]);
  });
  it("says whole hours only where there's room", () => {
    expect(nightMarks(22 * 60 + 50, 496).map((m) => m.at)).toEqual([0, 250, 496]); // 22:50, 3:00, 7:06
    expect(nightMarks(60, 120).map((m) => m.at)).toEqual([0, 120]);
  });
});

describe("a heart rate by the minute", () => {
  it("stops where the watch was off", () => {
    const v = Array.from({ length: 200 }, (_, i) => (i >= 60 && i < 110 ? 0 : 60));
    const p = pieces(v, 4);
    expect(p.map((x) => [x[0].at, x[x.length - 1].at])).toEqual([[1.5, 57.5], [109.5, 197.5]]);
    expect(pieces([0, 0, 0], 1)).toEqual([]);
  });
  it("picks the nearest minute there is, and none far away", () => {
    const v = [...new Array(50).fill(0), 61, ...new Array(50).fill(0)];
    expect(nearest(v, 45)).toBe(50);
    expect(nearest(v, 5)).toBeNull();
  });
  it("has the evening they fell asleep in and the walk, on that day only", () => {
    const d = {
      readings: [],
      watch: {
        "2026-12-29": { sleep: [{ id: "a", start: "2026-12-28T23:00:00+11:00", end: "2026-12-29T06:30:00+11:00", h: 7, src: "w" }], moves: [{ id: "m", start: "2026-12-29T15:30:00+11:00", min: 55, what: "Walk", src: "w" }] },
        "2026-12-30": { sleep: [{ id: "b", start: "2026-12-29T22:45:00+11:00", end: "2026-12-30T07:00:00+11:00", h: 8, src: "w" }] },
      },
    } as unknown as HealthData;
    expect(stretches(d, "2026-12-29").map((s) => [s.what, s.from, s.to])).toEqual([["Asleep", 0, 390], ["Walk", 930, 985], ["Asleep", 1365, 1440]]);
    expect(stretches(d, "2026-12-31")).toEqual([]);
  });
});
