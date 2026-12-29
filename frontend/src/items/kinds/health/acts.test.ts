import { describe, expect, it } from "vitest";

import { doctorQuestion, subjectOf } from "./acts";
import { countryOf, lineFor } from "./lines";
import { midName } from "./say";
import type { HealthData, LabResult, Reading } from "./types";

const lab = (id: string, test: string, day: string): LabResult => ({ id, day, test, value: 24, value_text: "", unit: "µg/L", ref_low: 30, ref_high: 300, flag: "", panel: "", note: "" });
const w = (day: string): Reading => ({ id: day, metric: "weight", at: `${day}T07:00:00+10:00`, value: 75, sys: null, dia: null, pulse: null, arm: null, position: null, context: null, bed: null, quality: null, note: "" });
const data = {
  profile: { birth_date: null }, settings: { weight_unit: "kg", length_unit: "cm", glucose_unit: "mmol", temp_unit: "c", water_unit: "ml", smoothing: 0.1, bp_target: null, today_tiles: [] }, custom_metrics: [], goals: [], symptoms: [],
  labs: [lab("old", "Ferritin", "2025-01-01"), lab("new", "Ferritin", "2026-12-17"), lab("chol", "Cholesterol", "2026-12-17"), lab("ldl", "LDL cholesterol", "2026-12-17"), lab("t", "T3", "2026-12-17")],
  readings: [w("2026-12-28")],
} as unknown as HealthData;
const id = (t: string) => {
  const s = subjectOf(data, t);
  return s?.lab?.id ?? s?.metric ?? null;
};

describe("what an answer is about", () => {
  it.each([
    ["Your ferritin went from 21 to 24.", "new"],
    ["LDL cholesterol is down a little.", "ldl"],
    ["Weight is down. Your ferritin is low, and ferritin moves slowly.", "new"],
    ["Your **weight** is 75 kg.", "weight"],
    ["You were overweighted by nothing.", null],
    ["Section T34 says so.", null],
    ["Sleep was fine.", null], // nothing written down about sleep
    ["", null],
  ])("%s", (t, want) => expect(id(t)).toBe(want));

  it("asks the doctor in words from the numbers, and not about steps", () => {
    const line = lineFor(data, countryOf("", null), "2026-12-30");
    expect(doctorQuestion(data, { lab: data.labs[1], name: "Ferritin" }, "2026-12-30", line)).toBe("Ferritin was 24 µg/L on 17 December. Should we do anything about it?");
    expect(doctorQuestion(data, { metric: "steps", name: "Steps" }, "2026-12-30", line)).toBeNull();
  });
});

describe("a test's name in a sentence", () => {
  it.each([
    ["Ferritin", "ferritin"],
    ["Vitamin D", "vitamin D"],
    ["LDL cholesterol", "LDL cholesterol"],
    ["HbA1c", "HbA1c"],
    ["TSH", "TSH"],
    ["C-reactive protein", "C-reactive protein"],
    ["Total cholesterol", "total cholesterol"],
  ])("%s", (name, said) => expect(midName(name)).toBe(said));
});
