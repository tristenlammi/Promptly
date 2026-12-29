import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { fit, goToPlace, minutesToday, placeNow, swaps, times } from "./fit";
import { estimateMinutes } from "./science";
import { file, library, SETTINGS } from "./testdata";
import type { Prescription, Settings, Workout } from "./types";

interface Case {
  name: string;
  settings?: Partial<Settings>;
  workouts?: Workout[];
  exercises?: Prescription[];
  minutes?: number;
  fits?: [string, number][];
  changes?: number;
  about?: number;
  exercise?: string;
  not?: string[];
  swaps?: string[];
}

const cases = JSON.parse(readFileSync(resolve(__dirname, "../../../../../backend/tests/workout_fit_cases.json"), "utf-8")) as unknown;

describe("the same cases as the backend", () => {
  // The settings a new file has there (models.py), where they matter here.
  const plain = { rest_compound_s: 180, rest_isolation_s: 90, bodyweight_kg: null, experience: "beginner" } as const;
  for (const c of cases as unknown as Case[])
    it(c.name, () => {
      const d = file({ workouts: c.workouts ?? [] }, { ...plain, ...c.settings });
      const lib = library(d);
      if (c.exercise) {
        expect(swaps(d, lib, c.exercise, { notThese: c.not }).map((x) => x.id)).toEqual(c.swaps);
        return;
      }
      const got = fit(d, lib, c.exercises ?? [], c.minutes);
      expect(got.exercises.map((r) => [r.exercise_id, r.sets])).toEqual(c.fits);
      expect(got.changes).toHaveLength(c.changes ?? 0);
      expect(estimateMinutes(got.exercises, lib, d.settings)).toBe(c.about);
    });
});

describe("where and how long", () => {
  it("offers an hour, forty and twenty-five", () => {
    expect(times(SETTINGS)).toEqual([60, 40, 25]);
    expect(times({ ...SETTINGS, session_minutes: 45 })).toEqual([45, 30, 20]);
    expect(times({ ...SETTINGS, session_minutes: 30 })).toEqual([30]);
  });
  it("holds a shorter time for that day only", () => {
    const d = file({ today: { date: "2026-11-02", minutes: 25 } });
    expect(minutesToday(d, "2026-11-02")).toBe(25);
    expect(minutesToday(d, "2026-11-03")).toBeNull();
  });
  it("remembers the equipment of each place", () => {
    const s = structuredClone(SETTINGS);
    goToPlace(s, "p1");
    s.places?.push({ ...structuredClone(placeNow(s)), id: "p2", name: "Home", equipment: ["dumbbell", "bench"], dumbbell_max_kg: 24 });
    goToPlace(s, "p2");
    expect([s.equipment, s.dumbbell_max_kg]).toEqual([["dumbbell", "bench"], 24]);
    s.dumbbell_max_kg = 30;
    goToPlace(s, "p1");
    expect([s.equipment, s.dumbbell_max_kg]).toEqual([["full_gym"], null]);
    goToPlace(s, "p2");
    expect(s.dumbbell_max_kg).toBe(30);
  });
});
