import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useAuthStore } from "@/store/authStore";

import { understand } from "./parse";
import type { HealthData, Reading } from "./types";

const NOW = "2026-12-29T21:10:00+11:00";
const zone = (timezone: string) => useAuthStore.setState({ user: { settings: { timezone } } } as never);

function file(patch: { weight?: number; units?: Record<string, string>; felt?: string[] } = {}): HealthData {
  const w: Partial<Reading>[] = patch.weight ? [{ id: "w", metric: "weight", at: "2026-12-28T07:00:00+11:00", value: patch.weight }] : [];
  return {
    settings: { weight_unit: "kg", length_unit: "cm", glucose_unit: "mmol", temp_unit: "c", water_unit: "ml", ...patch.units },
    custom_metrics: [{ id: "c1", name: "Peak flow", unit: "l/min", aggregate: "avg", decimals: 0, higher_is_better: true }],
    readings: w,
    symptoms: (patch.felt ?? []).map((name, i) => ({ id: `s${i}`, name, at: NOW, severity: 4, tags: [], note: "" })),
  } as unknown as HealthData;
}
const said = (t: string, d = file({ weight: 75.9 }), now = NOW) => {
  const u = understand(t, d, now);
  return [...u.found.map((f) => f.said), ...u.rest.map((r) => `? ${r}`), ...u.wrong.map((r) => `! ${r}`)];
};

describe("typing it in", () => {
  beforeEach(() => zone("Australia/Sydney"));
  afterEach(() => useAuthStore.setState({ user: null } as never));

  it.each([
    ["75.4, slept 11 to 6:30", ["75.4 kg", "Slept 23:00 to 06:30, 7h 30m"]],
    ["75,4", ["75.4 kg"]],
    ["75.4 and 128/82", ["75.4 kg", "128/82"]],
    ["75.4,128/82", ["75.4 kg", "128/82"]],
    ["weight 75", ["75 kg"]],
    ["166 lb", ["166 lb"]],
    ["11st 12", ["11st 12"]],
    ["BP 128 over 82 pulse 64", ["128/82, pulse 64"]],
    ["82/128", ["! 82/128 can’t be right for blood pressure."]],
    ["slept 22:45-6", ["Slept 22:45 to 06:00, 7h 15m"]],
    ["slept 1 to 8", ["Slept 01:00 to 08:00, 7h 00m"]],
    ["slept 12 to 7", ["Slept 00:00 to 07:00, 7h 00m"]],
    ["slept 7.5 hours", ["Slept 7h 30m"]],
    ["slept 7h 20", ["Slept 7h 20m"]],
    ["7 hours sleep", ["Slept 7h 00m"]],
    ["nap 2 to 3", ["Slept 14:00 to 15:00, 1h 00m"]],
    ["mood good", ["Mood good"]],
    ["feeling great", ["Mood great"]],
    ["mood 2/5", ["Mood low"]],
    ["8,200 steps", ["Steps 8,200"]],
    ["steps 8200", ["Steps 8,200"]],
    ["resting heart rate 58", ["Resting heart rate 58 bpm"]],
    ["sugar 5.6", ["Blood glucose 5.6 mmol/L"]],
    ["temp 38.2", ["Temperature 38.2 °C"]],
    ["waist 32 in", ["Waist 32 in"]],
    ["peak flow 420", ["Peak flow 420 l/min"]],
    ["bad headache", ["Headache, a lot"]],
    ["headache 4/10", ["Headache, quite a bit"]],
    ["headache", ["Headache"]],
    ["temp 82", ["! 82 can’t be right for temperature."]],
    ["7", ["? 7"]],
    ["the doctor said it's fine, 75.2", ["75.2 kg", "? the doctor said it's fine"]],
    ["is 75.4 good?", ["? is 75.4 good?"]],
    ["", []],
  ])("%s", (typed, says) => expect(said(typed)).toEqual(says));

  it("a bare number is a weight only when it can be theirs", () => {
    expect(said("82", file({ weight: 75 }))).toEqual(["82 kg"]);
    expect(said("120", file({ weight: 75 }))).toEqual(["? 120"]);
    expect(said("75", file())).toEqual(["? 75"]);
    expect(said("75.4", file())).toEqual(["75.4 kg"]);
    const lb = understand("166.2", file({ weight: 75, units: { weight_unit: "lb" } }), NOW).found[0];
    expect(lb.said).toBe("166.2 lb");
    expect(lb.reading?.value).toBeCloseTo(75.387, 2);
  });

  it("a symptom they've had before is known by its name", () => expect(said("wrist pain a lot", file({ felt: ["Wrist pain"] }))).toEqual(["Wrist pain, a lot"]));

  it("is on the right day, in their own time zone", () => {
    const one = (t: string, now = NOW) => understand(t, file({ weight: 75 }), now).found[0];
    expect(one("75.4").reading?.at).toBe(NOW);
    expect(one("yesterday 75.4").reading?.at).toBe("2026-12-28T21:10:00+11:00");
    expect(one("yesterday 75.4").day).toBe("2026-12-28");
    expect(one("75.4 at 7:30").reading?.at).toBe("2026-12-29T07:30:00+11:00");
    expect(one("75.4 this morning").reading?.at).toBe("2026-12-29T08:00:00+11:00");
    expect(one("slept 11 to 6:30").reading).toMatchObject({ bed: "2026-12-28T23:00:00+11:00", at: "2026-12-29T06:30:00+11:00", value: 7.5 });
    expect(one("slept 11 to 6:30 last night").reading?.at).toBe("2026-12-29T06:30:00+11:00");
    expect(one("slept 11 to 6:30 yesterday").reading?.at).toBe("2026-12-28T06:30:00+11:00");
    zone("America/New_York");
    expect(one("slept 11 to 6:30", "2026-12-29T07:00:00-05:00").reading?.bed).toBe("2026-12-28T23:00:00-05:00");
  });

  it("a night the clocks change on has its own length", () => {
    // Sydney, 4 October 2026: 2:00 became 3:00.
    expect(understand("slept 11 to 7", file(), "2026-10-04T08:00:00+11:00").found[0].reading?.value).toBe(7);
  });

  it("nothing that is still to come", () => {
    expect(said("75.4 at 23:00")).toEqual(["! 75.4 at 23:00: that’s still to come."]);
  });

  it("a night that isn't over yet is the one before", () => {
    const f = understand("slept 11 to 6:30", file(), "2026-12-29T00:40:00+11:00").found[0];
    expect(f).toMatchObject({ day: "2026-12-28", reading: { bed: "2026-12-27T23:00:00+11:00", at: "2026-12-28T06:30:00+11:00" } });
  });

  it("water is in Macros, for who has it", () => {
    expect(understand("water 250", file(), NOW, { waterElsewhere: true }).wrong).toEqual(["Water is in Macros now."]);
    expect(understand("water 250", file(), NOW).found[0].reading?.value).toBe(250);
  });
});
