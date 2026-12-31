import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { addDays } from "@/items/ui/format";

import { how } from "./how";
import { countryOf, type Country } from "./lines";
import type { HealthData, Reading } from "./types";
import { allRows, rowsOf, takeOut, sourceName } from "./watch";

/* The same table as backend/tests/test_health_how.py: the page and the server
 * say the same words for the same numbers. */

interface Case {
  name: string;
  follow: string[];
  country: Country;
  series: { metric: string; ago: [number, number]; every: number; from: number | number[]; to: number | number[] }[];
  readings?: Partial<Reading>[];
  symptoms?: { at: string; name: string; severity: number; note?: string }[];
  target?: { sys: number; dia: number; who: string };
  birth?: string;
  tone: string;
  says: string;
}
const TABLE = JSON.parse(readFileSync(resolve(__dirname, "../../../../../backend/tests/health_how_cases.json"), "utf-8")) as { now: string; places: [string, string, Country][]; cases: Case[] };
const TODAY = TABLE.now.slice(0, 10);

const reading = (r: Partial<Reading>): Reading => ({ id: "", metric: "", at: "", value: null, sys: null, dia: null, pulse: null, arm: null, position: null, context: null, bed: null, quality: null, note: "", ...r });

function file(patch: Partial<HealthData> = {}): HealthData {
  return {
    profile: { height_cm: null, birth_date: null, sex: "unspecified", blood_type: "", conditions: [], allergies: [], emergency_contact: "", emergency_notes: "", care_team: [] },
    settings: { weight_unit: "kg", length_unit: "cm", glucose_unit: "mmol", temp_unit: "c", water_unit: "ml", smoothing: 0.1, today_tiles: [], bp_target: null, country: "" } as unknown as HealthData["settings"],
    custom_metrics: [], goals: [], readings: [], symptoms: [], periods: [], medications: [], doses: [], appointments: [], labs: [], vaccinations: [], watch: {}, sources: [], gone: [],
    ...patch,
  };
}

function build(c: Case): HealthData {
  const rows: Reading[] = [];
  for (const s of c.series) {
    const days: number[] = [];
    for (let d = s.ago[0]; d >= s.ago[1]; d -= s.every) days.push(d);
    const n = Math.max(1, days.length - 1);
    days.forEach((d, i) => {
      const mid = (a: number, b: number) => a + ((b - a) * i) / n;
      const at = `${addDays(TODAY, -d)}T07:00:00+11:00`;
      const [a, b] = [s.from, s.to];
      if (Array.isArray(a) && Array.isArray(b)) rows.push(reading({ id: `${s.metric}${d}_${i}`, metric: s.metric, at, sys: Math.trunc(mid(a[0], b[0]) + 0.5), dia: Math.trunc(mid(a[1], b[1]) + 0.5) }));
      else rows.push(reading({ id: `${s.metric}${d}_${i}`, metric: s.metric, at, value: mid(a as number, b as number) }));
    });
  }
  (c.readings ?? []).forEach((r, i) => rows.push(reading({ id: `r${i}`, ...r })));
  rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const f = file({ readings: rows, symptoms: (c.symptoms ?? []).map((s, i) => ({ id: `s${i}`, tags: [], note: "", ...s })) });
  f.settings.today_tiles = c.follow;
  f.settings.bp_target = c.target ?? null;
  f.profile.birth_date = c.birth ?? null;
  return f;
}

describe("the sentence", () => {
  it.each(TABLE.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const got = how(build(c), TABLE.now, c.country);
    expect(got.parts.map((p) => (p.m ? `[${p.t}]` : p.t)).join("")).toBe(c.says);
    expect(got.tone).toBe(c.tone);
  });
  it.each(TABLE.places)("%s / %s is %s", (location, zone, key) => expect(countryOf(location, zone)).toBe(key));
});

describe("readings from a watch", () => {
  const night = (id: string, patch = {}) => ({ id, start: "2026-12-28T23:05:00+11:00", end: "2026-12-29T06:35:00+11:00", h: 7.1, src: "w", ...patch });
  it("sits beside what was typed, each thing once", () => {
    const d = file({
      readings: [reading({ id: "a", metric: "steps", at: "2026-12-29T20:00:00+11:00", value: 4000 }), reading({ id: "b", metric: "resting_hr", at: "2026-12-29T08:00:00+11:00", value: 58 })],
      watch: { "2026-12-29": { steps: { v: 9120, src: "w" }, resting_hr: { v: 61, src: "w" }, sleep: [night("p", { h: 7.4 }), night("w", { deep: 60, rem: 90 })] } },
    });
    expect(rowsOf(d, "steps").map((r) => r.value)).toEqual([4000, 9120]); // the day takes the higher
    expect(rowsOf(d, "resting_hr").map((r) => r.id)).toEqual(["b"]);
    expect(rowsOf(d, "sleep").map((r) => [r.id, r.deep])).toEqual([["w", 60]]); // the one that knows more
    expect(allRows(d)).toBe(allRows(d));
  });
  it("a night the person wrote down is theirs; a nap that day stays", () => {
    const typed = reading({ id: "t", metric: "sleep", at: "2026-12-29T06:30:00+11:00", bed: "2026-12-28T23:00:00+11:00", value: 7.5 });
    const nap = { id: "n", start: "2026-12-29T14:00:00+11:00", end: "2026-12-29T14:30:00+11:00", h: 0.5, src: "w" };
    expect(rowsOf(file({ readings: [typed], watch: { "2026-12-29": { sleep: [night("w"), nap] } } }), "sleep").map((r) => r.id)).toEqual(["t", "n"]);
  });
  it("taken out stays out, and only a device's is remembered", () => {
    const d = file({ readings: [reading({ id: "mine", metric: "weight", value: 70 }), reading({ id: "w12", metric: "weight", value: 71, src: "s" })], watch: { "2026-12-29": { steps: { v: 1, src: "w" }, sleep: [night("w9")] } } });
    for (const id of ["mine", "w12", "steps:2026-12-29", "w9", "w9"]) takeOut(d, id);
    expect(d.readings).toEqual([]);
    expect(d.watch).toEqual({});
    expect(d.gone).toEqual(["w12", "steps:2026-12-29", "w9"]);
  });
});

it("names Google's app, which the phone calls just Health", () => {
  expect(sourceName("Health")).toBe("Google Health");
  expect(sourceName("Pixel Watch 4")).toBe("Pixel Watch 4");
  expect(sourceName(undefined)).toBe("");
});
