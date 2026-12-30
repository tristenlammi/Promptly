import { describe, expect, it } from "vitest";

import { summary } from "./TimeChart";
import { curve, marks, nearest, reach, runs, spanWords, stretches, times, type TimeData } from "./overTime";

const at = (h: number, m = 0) => new Date(2026, 11, 30, h, m).getTime() / 1000;
const line = (points: TimeData["points"], over: Partial<TimeData> = {}): TimeData => ({ kind: "line", start: at(0), end: at(24), step: 0, points, ...over });

describe("a graph over time", () => {
  it("breaks its line where nothing is known", () => {
    expect(runs([[1, 2], [2, null], [3, 4], [4, 5], [5, null]]).map((r) => r.length)).toEqual([1, 2]);
  });
  it("goes through its points and never past them", () => {
    const d = curve([[0, 10], [10, 10], [20, 0], [30, 0]]);
    const ys = [...d.matchAll(/-?\d+(?:\.\d+)? (-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...ys)).toBeLessThanOrEqual(10);
    expect(curve([])).toBe("");
  });
  it("doesn't make a mountain of a tenth of a degree", () => {
    expect(reach(line([[at(1), 21], [at(2), 21.2]]), 2)).toEqual([20.1, 22.1]);
    expect(reach(line([[at(1), 10], [at(2), 30]]), 2)).toEqual([10, 30]);
    expect(reach(line([[at(1), 3], [at(2), 5]], { kind: "bars" }), 0)).toEqual([0, 5]);
    expect(reach(line([]), 2)).toEqual([0, 1]);
  });
  it("marks round numbers", () => {
    expect(marks(18.3, 24.1)).toEqual([20, 22, 24]);
    expect(marks(0, 1340)).toEqual([0, 500, 1000]);
    expect(marks(5, 5)).toEqual([5]);
  });
  it("says hours for a day, days for a week and dates for a month", () => {
    expect(times(at(3), at(27), 500).map((t) => new Date(t.t * 1000).getHours())).toEqual([6, 12, 18, 0]);
    expect(times(at(3), at(27), 200)).toHaveLength(2);
    expect(times(at(3) - 7 * 86400, at(3), 500).length).toBe(7);
    expect(times(at(3) - 30 * 86400, at(3), 600).length).toBe(6);
  });
  it("finds the point under a finger, not a gap", () => {
    expect(nearest([[10, 1], [20, null], [40, 2]], 22)).toBe(0);
    expect(nearest([[10, 1], [20, null], [40, 2]], 39)).toBe(2);
    expect(nearest([[10, null]], 10)).toBe(-1);
  });
  it("joins what was on into stretches, within the time shown", () => {
    const data = line([[at(-2), 0], [at(1), 1], [at(2), 1], [at(3), 0], [at(20), null]], { kind: "steps" });
    expect(stretches(data).map((s) => [s.on, Math.round((s.to - s.from) / 3600)])).toEqual([[false, 1], [true, 2], [false, 17], [null, 4]]);
    expect(summary(data, String, ["Open", "Closed"])).toMatch(/^Open once, for 2 h in all/);
    expect(summary(line([[at(0), 0]], { kind: "steps" }), String, ["Open", "Closed"])).toBe("Closed all this time.");
  });
  it("says how long in few words", () => {
    expect([20, 60 * 45, 3600 * 2, 3600 * 2 + 600, 3600 * 72].map(spanWords)).toEqual(["under a minute", "45 min", "2 h", "2 h 10 min", "3 days"]);
  });
});
