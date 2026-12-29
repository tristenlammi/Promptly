import { describe, expect, it } from "vitest";

import { planWords } from "./planWords";

// A Wednesday.
const NOW = new Date(2026, 11, 30, 10, 0);
const at = (s: string, now = NOW) => {
  const p = planWords(s, now);
  return p && [p.day, p.time];
};

describe("planWords", () => {
  it("knows the days people name", () => {
    expect(at("What are we doing Saturday?")).toEqual(["2027-01-02", null]);
    expect(at("Swimming tomorrow at 9am")).toEqual(["2026-12-31", "09:00"]);
    expect(at("Beach this Saturday")).toEqual(["2027-01-02", null]);
    expect(at("Beach next Saturday")).toEqual(["2027-01-09", null]);
    // Next Tuesday is already next week.
    expect(at("See you next Tuesday")).toEqual(["2027-01-05", null]);
    expect(at("Lunch the day after tomorrow")).toEqual(["2027-01-01", "12:30"]);
    expect(at("On Wednesday then")).toEqual(["2027-01-06", null]);
    expect(at("Sat at 6?")).toEqual(["2027-01-02", "18:00"]);
    expect(at("a bbq on the weekend")).toEqual(["2027-01-02", null]);
  });

  it("knows dates", () => {
    expect(at("Milo's concert is on 14 March at 6:30pm")).toEqual(["2027-03-14", "18:30"]);
    expect(at("March 14th?")).toEqual(["2027-03-14", null]);
    expect(at("dentist on the 6th at 10")).toEqual(["2027-01-06", "10:00"]);
    expect(at("31 february")).toBeNull();
  });

  it("reads times the way people mean them", () => {
    expect(at("dinner tonight at 7")).toEqual(["2026-12-30", "19:00"]);
    expect(at("dinner tonight")).toEqual(["2026-12-30", "18:00"]);
    expect(at("today at 8")).toEqual(["2026-12-30", "08:00"]);
    expect(at("Friday half past six")).toEqual(["2027-01-01", "18:30"]);
    expect(at("Friday at 18:00")).toEqual(["2027-01-01", "18:00"]);
    expect(at("Friday noon")).toEqual(["2027-01-01", "12:00"]);
    expect(at("Friday morning")).toEqual(["2027-01-01", "09:00"]);
    expect(at("Friday night")).toEqual(["2027-01-01", "18:00"]);
    expect(at("Friday, 12am")).toEqual(["2027-01-01", "00:00"]);
    expect(at("Friday at 6 Beach Road")).toEqual(["2027-01-01", null]);
  });

  it("leaves everything else alone", () => {
    for (const s of ["We sat in the sun", "last Saturday was great", "every Friday", "I was wed in 1998", "6pm works", "Mondays are the worst", "see https://x.test/saturday", "I may 12 of them", "ok", "movie night"]) expect(at(s), s).toBeNull();
  });

  it("calls the plan what they called it", () => {
    const t = (s: string) => planWords(s, NOW)?.title;
    expect(t("Dinner at ours Saturday at 6pm?")).toBe("Dinner at ours");
    expect(t("Let's go to the beach on Saturday")).toBe("The beach");
    expect(t("How about pizza tomorrow?")).toBe("Pizza");
    expect(t("What are we doing Saturday?")).toBe("");
    expect(t("Saturday at 6: movie night")).toBe("Movie night");
  });

  it("says which words it went by", () => {
    expect(planWords("Dinner Saturday at 6pm?", NOW)?.said).toBe("Saturday at 6pm");
  });
});
