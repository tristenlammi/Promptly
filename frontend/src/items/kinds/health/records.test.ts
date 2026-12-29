import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuthStore } from "@/store/authStore";

import { questions } from "./ask";
import { find, index } from "./find";
import { gauge, labWords, outside, reports, sameUnit } from "./labs";
import { paneOf } from "./panes";
import { countryOf, lineFor } from "./lines";
import { explain, rowWords } from "./say";
import type { HealthData, LabResult, Reading, Symptom } from "./types";
import { buildCsv, paperOf } from "./VisitReport";

const TODAY = "2026-12-30";
const lab = (p: Partial<LabResult>): LabResult => ({ id: "l", day: "2026-12-17", test: "Ferritin", value: 24, value_text: "", unit: "µg/L", ref_low: 30, ref_high: 300, flag: "", panel: "", note: "", ...p });
const at = (metric: string, day: string, p: Partial<Reading>): Reading => ({ id: `${metric}${day}`, metric, at: `${day}T07:00:00+10:00`, value: null, sys: null, dia: null, pulse: null, arm: null, position: null, context: null, bed: null, quality: null, note: "", ...p });
const file = (p: Partial<HealthData> = {}): HealthData =>
  ({
    profile: { height_cm: 176, birth_date: "1984-05-17", sex: "male", blood_type: "O+", conditions: [], allergies: ["Penicillin"], emergency_contact: "Sam, 0400 000 000", emergency_notes: "secret", care_team: [] },
    settings: { weight_unit: "kg", length_unit: "cm", glucose_unit: "mmol", temp_unit: "c", water_unit: "ml", smoothing: 0.1, today_tiles: [], bp_target: null, country: "AU", refill_days: 7 },
    custom_metrics: [], goals: [], readings: [], symptoms: [], periods: [], medications: [], doses: [], appointments: [], labs: [], vaccinations: [], ...p,
  }) as unknown as HealthData;

describe("reading a result", () => {
  it.each([
    [[lab({})], "Below the range this lab uses (30 to 300). What it means for you is a question for your doctor."],
    [[lab({ id: "a", day: "2026-06-22", value: 22 }), lab({})], "Below the range this lab uses (30 to 300), and up from 22 on 22 June. What it means for you is a question for your doctor."],
    [[lab({ id: "a", day: "2025-06-22", value: 40 }), lab({ value: 40 })], "Inside the range this lab uses (30 to 300), the same as on 22 June 2025."],
    [[lab({ value: 400, ref_low: null })], "Above the range this lab uses (up to 300). What it means for you is a question for your doctor."],
    [[lab({ value: 400, ref_low: null, ref_high: null })], "The lab gave no range with it."],
    // Another unit: never held side by side.
    [[lab({ id: "a", day: "2026-06-22", value: 0.05, unit: "nmol/L" }), lab({ value: 40 })], "Inside the range this lab uses (30 to 300). The one before was in another unit, so the two can't be held side by side."],
    [[lab({ value: null, value_text: "Positive", ref_low: null, ref_high: null, flag: "abnormal" })], "The lab marked this one as not normal. What it means for you is a question for your doctor."],
    [[lab({ flag: "critical" })], "Below the range this lab uses (30 to 300). The lab marked it as critical. If nobody has called you about it yet, call your doctor or clinic today."],
  ])("says where it is, and no more (%#)", (labs, words) => {
    expect(labWords(file({ labs }), labs[labs.length - 1], TODAY)).toBe(words);
  });

  it("draws it in the lab's own range", () => {
    const g = gauge(lab({}));
    expect(g && g.at < g.from && g.from < g.to).toBe(true);
    const mid = gauge(lab({ value: 5, ref_low: 4, ref_high: 6 }));
    expect(mid && Math.round(mid.at)).toBe(50);
    const only = gauge(lab({ value: 3.3, ref_low: null, ref_high: 3.4 }));
    expect(only && only.from === 0 && only.at < only.to).toBe(true);
    expect(gauge(lab({ ref_low: null, ref_high: null }))).toBeNull();
    expect(gauge(lab({ value: null, value_text: "Negative" }))).toBeNull();
    expect(gauge(lab({ value: 0, ref_low: 0.4, ref_high: 40 }))?.at).toBe(4);
  });

  it("knows one unit written two ways, and no others", () => {
    expect(sameUnit(lab({ unit: "μg/L" }), lab({ unit: "µg/l" }))).toBe(true);
    expect(sameUnit(lab({ unit: "mmol/L" }), lab({ unit: "mg/dL" }))).toBe(false);
    expect(sameUnit(lab({ unit: "" }), lab({ unit: "mg/dL" }))).toBe(false);
  });

  it("keeps a report together, the newest first", () => {
    const r = reports(file({ labs: [lab({ id: "a", day: "2026-06-22" }), lab({ source_file_id: "f1", source: "blood.pdf" }), lab({ id: "c", test: "TSH", value: 2, ref_low: 0.4, ref_high: 4 })] }));
    expect(r.map((x) => [x.day, x.rows.length])).toEqual([["2026-12-17", 2], ["2026-06-22", 1]]);
    expect(r[0].files).toEqual([{ id: "f1", name: "blood.pdf" }]);
    expect(r[0].rows.filter(outside).length).toBe(1);
  });
});

describe("finding things", () => {
  const d = file({
    labs: [lab({ id: "old", day: "2025-01-01", value: 20 }), lab({ id: "new" })],
    appointments: [{ id: "v", at: "2026-06-22T09:00:00+10:00", title: "Blood pressure", who: "Dr Osei", provider_id: null, location: "", questions: [], notes: "Started ramipril", done: true }],
    symptoms: [{ id: "s", at: "2026-12-20T10:00:00+10:00", name: "Headache", severity: 3, tags: ["coffee"], note: "" }],
    readings: [at("weight", "2026-12-28", { value: 75.4 })],
  });
  const names = (q: string) => find(index(d, TODAY), q).map((h) => `${h.pane ?? h.metric} ${h.id ?? ""}`.trim());
  it.each([
    ["ferr", ["results new"]],
    ["osei", ["visits v"]],
    ["ramipril", ["visits v"]],
    ["coffee", ["felt Headache"]],
    ["penicillin", ["about"]],
    ["weight", ["weight"]],
    ["osei june", ["visits v"]],
    ["zzz", []],
    ["  ", []],
  ])("%s", (q, hits) => expect(names(q)).toEqual(hits));
  it("never finds what's only for an emergency", () => expect(names("secret")).toEqual([]));
});

describe("old addresses", () => {
  it.each([["meds", "medicines"], ["medicines", "medicines"], ["visits", "visits"], ["vaccinations", "vaccinations"], ["labs", "results"], ["today", null], ["trends", null], ["records", null], [null, null], ["cycle", null]])("%s", (tab, pane) => expect(paneOf(tab, file())).toBe(pane));
});

describe("the page for the doctor", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-30T10:00:00+10:00") });
    useAuthStore.setState({ user: { settings: { timezone: "Australia/Brisbane" } } } as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.setState({ user: null } as never);
  });
  const s = (day: string, severity: number, tags: string[]): Symptom => ({ id: day, at: `${day}T10:00:00+10:00`, name: "Headache", severity, tags, note: "" });
  const d = file({
    readings: [at("bp", "2026-12-01", { sys: 130, dia: 80 }), at("bp", "2026-12-02", { sys: 140, dia: 90 }), at("bp", "2025-12-02", { sys: 190, dia: 90 }), at("weight", "2026-12-01", { value: 76 }), at("weight", "2026-12-28", { value: 75 })],
    labs: [lab({}), lab({ id: "in", test: "TSH", value: 2, ref_low: 0.4, ref_high: 4 })],
    symptoms: [s("2026-12-10", 3, ["coffee"]), s("2026-12-20", 3, ["coffee"])],
  });
  it("says what the numbers did, without a verdict on any of them", () => {
    const p = paperOf(d, "2026-11-01", TODAY, TODAY);
    expect(p.readings).toEqual([
      ["Weight", "76 kg to 75 kg, 2 days written down"],
      ["Blood pressure at home", "135/85 on average, from 130/80 to 140/90, 2 readings. The usual line in Australia at home is 135/85."],
    ]);
    expect(p.labs).toEqual([["Ferritin", "24 µg/L, the lab's range is 30 to 300, 17 December"]]);
    expect(p.felt).toEqual([["Headache", "2 times, mostly a little, the last 20 December, often with coffee"]]);
    expect(JSON.stringify(p)).not.toContain("secret");
  });
  it("has no word for one reading in the table either", () => {
    const csv = buildCsv(d, "2026-11-01", TODAY, "readings", false);
    expect(csv).toContain("reading,2026-12-01,07:00,Blood pressure,130/80,mmHg,");
    expect(csv.toLowerCase()).not.toMatch(/hypertension|stage|high/);
  });
});

describe("words beside the numbers", () => {
  const line = lineFor(file(), countryOf("Perth, Australia", null), TODAY);
  it("doesn't judge two readings", () => {
    const d = file({ readings: [at("bp", "2026-12-28", { sys: 150, dia: 95 }), at("bp", "2026-12-29", { sys: 152, dia: 95 })] });
    const w = rowWords(d, "bp", TODAY, line);
    expect(w?.value).toBe("152/95");
    expect(w?.second).toMatch(/^Needs \d more days?$/);
    expect(explain(d, "bp", TODAY, line)).toContain("The usual line in Australia is under 135/85");
  });
  it("asks only questions", () => {
    for (const d of [file(), file({ labs: [lab({})], symptoms: [1, 2, 3].map((n) => ({ id: `${n}`, at: `2026-12-1${n}T10:00:00+10:00`, name: "Headache", severity: 3, tags: [], note: "" })) })]) {
      const q = questions(d);
      expect(q.length).toBeGreaterThan(0);
      for (const x of q) expect(x.endsWith("?")).toBe(true);
    }
  });
});
