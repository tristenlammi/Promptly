import { describe, expect, it } from "vitest";
import { columns, dragged, slot, without, type Area, outside } from "./geometry";

const area = (list: Area[]) => list.reduce((n, [l, t, r, b]) => n + (r - l) * (b - t), 0);

describe("what the app's page keeps for itself", () => {
  it("is the window without the pages", () => {
    const kept = without([0, 0, 100, 100], [[0, 20, 80, 100]]);
    expect(kept).toEqual([[0, 0, 100, 20], [80, 20, 100, 100]]);
  });
  it("leaves the gap between pages, and copes with none and with one that sticks out", () => {
    const all: Area = [0, 0, 100, 100];
    expect(area(without(all, [[0, 0, 40, 100], [50, 0, 100, 100]]))).toBe(1000);
    expect(without(all, [])).toEqual([all]);
    expect(area(without(all, [[50, 50, 200, 200], [10, 10, 10, 90]]))).toBe(7500);
  });
});

describe("pages side by side", () => {
  const stage: Area = [0, 0, 1016, 500];
  it("share the width", () => {
    expect(columns(stage, [0.5, 0.25, 0.25]).map(([l, , r]) => [l, r])).toEqual([[0, 500], [508, 758], [766, 1016]]);
  });
  it("are resized two at a time, and never to nothing", () => {
    const wide = dragged([0.5, 0.5], 0, 100, 1008);
    expect(wide[0]).toBeCloseTo(0.6);
    expect(wide[0]! + wide[1]!).toBeCloseTo(1);
    expect(dragged([0.5, 0.5], 0, -5000, 1008)[0]).toBeCloseTo(0.26);
    expect(dragged([0.4, 0.3, 0.3], 1, 50, 1016)[0]).toBe(0.4);
  });
  it("take a dropped tab where it is nearest", () => {
    const two = columns(stage, [0.5, 0.5]);
    expect([10, 400, 900].map((x) => slot(x, two))).toEqual([0, 1, 2]);
  });
});

it("outside a rounded corner is most at its tip and nothing along the edges", () => {
  const lines = outside([100, 50, 200, 150], 12);
  expect(lines).toHaveLength(48);
  expect(lines[0]![2] - 100).toBeGreaterThan(6);
  expect(lines[44]![2] - 100).toBeLessThan(0.1);
  for (const [l, t, r, b] of lines) {
    expect(r).toBeGreaterThan(l);
    expect(l >= 100 && r <= 200 && t >= 50 && b <= 150).toBe(true);
  }
});
