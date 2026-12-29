import { describe, expect, it } from "vitest";

import type { Facts, Plan } from "./book";
import { blankContact } from "./model";
import { howLong, onDay, soonLines, twice, twiceTitle } from "./soon";
import type { Handle } from "./shared";
import type { Contact, ContactsData, Settings } from "./types";

const settings = { name_order: "first_last", sort_by: "first", not_duplicates: [], phone_country: "AU" } as unknown as Settings;
const groups = [
  { id: "fam", name: "Family", color: null, description: "" },
  { id: "work", name: "Work", color: null, description: "" },
];
const book = (contacts: Contact[], facts: Partial<Facts> = {}, over: Partial<Settings> = {}) => {
  const data: ContactsData = { contacts, groups, settings: { ...settings, ...over } };
  return { data, item: { data } as unknown as Handle, facts: { last: {}, soon: {}, users: {}, ...facts } };
};
// A Tuesday.
const TODAY = "2026-12-29";

describe("the lines on top of the list", () => {
  it("says a birthday this week, but only of people you're close to", () => {
    const mum = blankContact({ id: "mum", first: "Helen", nickname: "Mum", birthday: "1961-01-04", groups: ["fam"] });
    const client = blankContact({ id: "x", first: "Zed", birthday: "1980-01-01", groups: ["work"] });
    expect(soonLines(book([mum, client]), TODAY).map((l) => [l.title, l.small])).toEqual([["Mum’s birthday, Monday", "Turning 66"]]);
  });

  it("counts the days the server found, and says when you'll see them", () => {
    const priya = blankContact({ id: "p", first: "Priya", cadence_days: 30, cadence_since: "2026-01-01" });
    const plan = { kind: "plan", day: "2027-01-01", title: "Dinner" } as Plan;
    expect(soonLines(book([priya], { last: { p: { day: "2026-11-10", how: "calendar" } }, soon: { p: plan } }), TODAY)).toMatchObject([
      { title: "It’s been 7 weeks since Priya", small: "You’re both at Dinner on Friday" },
    ]);
    expect(soonLines(book([priya], { last: { p: { day: "2026-12-20", how: "call" } } }), TODAY)).toEqual([]);
  });

  it("never nags about people you didn't choose, and never says more than two", () => {
    expect(soonLines(book([blankContact({ first: "Ann" })]), TODAY)).toEqual([]);
    const many = ["a", "b", "c", "d"].map((id) => blankContact({ id, first: id, cadence_days: 7, cadence_since: "2026-01-01" }));
    expect(soonLines(book(many), TODAY)).toHaveLength(2);
  });

  it("says how long and when in plain words", () => {
    expect([1, 9, 49, 130, 800].map(howLong)).toEqual(["1 day", "9 days", "7 weeks", "4 months", "2 years"]);
    expect(["2026-12-29", "2026-12-30", "2027-01-01", "2027-01-14"].map((d) => onDay(d, TODAY)).slice(0, 3)).toEqual(["today", "tomorrow", "on Friday"]);
  });
});

describe("someone who is here twice", () => {
  const sam = blankContact({ id: "a", first: "Sam", last: "Rivera", favorite: true, phones: [{ label: "", value: "0401 555 882" }] });
  const again = blankContact({ id: "b", first: "S Rivera", phones: [{ label: "", value: "+61 401 555 882" }] });

  it("is found by a number, not by a name", () => {
    const t = twice(book([again, sam]), "AU");
    expect(t && [twiceTitle(t), t.why, t.keep.id, t.others.map((c) => c.id)]).toEqual(["Sam Rivera is here twice", "Same phone number", "a", ["b"]]);
    expect(twice(book([sam, blankContact({ id: "c", first: "Sam", last: "Rivera" })]), "AU")).toBeNull();
  });

  it("isn't asked again once you said they're two people", () => {
    expect(twice(book([sam, again], {}, { not_duplicates: ["a|b"] }), "AU")).toBeNull();
  });
});
