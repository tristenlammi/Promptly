import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { beads, checkFixtures, dn, sayHits, type FixtureCase } from "./engine";
import { blankHabit } from "./util";
import type { HabitsData } from "./types";

const cases = JSON.parse(readFileSync(resolve(__dirname, "../../../../../backend/tests/habits_engine_fixtures.json"), "utf-8")) as FixtureCase[];

describe("the days of a habit", () => {
  it("come out as they do on the server", () => {
    expect(cases.length).toBeGreaterThan(10);
    expect(checkFixtures(cases)).toEqual([]);
  });

  it("a miss costs one day, and part of the way shows as part", () => {
    const data = { habits: [], settings: {}, reviews: [] } as unknown as HabitsData;
    const day = (n: number) => `2026-06-${String(n).padStart(2, "0")}`;
    const log = (n: number, value: number, skipped = false) => ({ day: day(n), value, note: "", skipped, reason: "", at: "" });
    const h = blankHabit(data, { name: "Water", type: "count", target: 8, start_date: day(1), logs: [log(1, 8), log(2, 8), log(4, 3), log(5, 0, true), log(6, 9)] });
    expect(beads(h, dn(day(7)), 7)).toEqual(["done", "done", "missed", "part", "rest", "done", "off"]);
    expect(sayHits(h, dn(day(7)))).toBe("3 of 5 days");
  });
});
