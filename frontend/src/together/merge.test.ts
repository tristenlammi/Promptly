import { describe, expect, it } from "vitest";

import type { MightItem, TogetherGroup, TogetherItem, TogetherPart } from "@/api/together";

import { accepted, beyondNext, inDays, merge, whoSees, without } from "./merge";

const item = (id: string, over: Partial<TogetherItem> = {}): TogetherItem => ({ kind: "note", id, title: id, why: "", subtitle: "", href: null, when: null, thumb: null, emoji: null, link_id: null, ...over });
const group = (key: TogetherGroup["key"], items: TogetherItem[], count = items.length): TogetherGroup => ({ key, title: key, count, note: "", items });
const maybe = (id: string): MightItem => ({ ...item(id), group: "notes", seen_by: [] });
const part = (over: Partial<TogetherPart> = {}): TogetherPart => ({
  about: { kind: "trip", id: "f:t", type: "trip", title: "Bali", href: "/", emoji: null }, shared_with: [], next: [], ready: [], groups: [], might: [], failed: [], ...over,
});

describe("merging the two parts", () => {
  it("puts late groups under early ones and one thing once", () => {
    const m = merge(part({ groups: [group("notes", [item("a", { link_id: "l" })]), group("calendar", [item("e")])] }), part({ groups: [group("mail", [item("m")]), group("notes", [item("a"), item("b")], 7)] }));
    expect(m.groups.map((g) => g.key)).toEqual(["calendar", "mail", "notes"]);
    expect(m.groups[2].items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(m.groups[2].count).toBe(7);
  });

  it("doesn't ask about what's already there", () => {
    const m = merge(part({ groups: [group("notes", [item("a")])] }), part({ might: [maybe("a"), maybe("b")] }));
    expect(m.might.map((i) => i.id)).toEqual(["b"]);
  });

  it("keeps only hand-made links of a group the page draws itself", () => {
    const photos = group("photos", [item("p1"), item("p2", { link_id: "l" })], 40);
    const m = merge(undefined, part({ groups: [photos] }), ["photos"]);
    expect(m.groups.map((g) => [g.count, g.items.map((i) => i.id)])).toEqual([[1, ["p2"]]]);
    expect(merge(undefined, part({ groups: [group("photos", [item("p1")])] }), ["photos"]).groups).toEqual([]);
  });

  it("doesn't repeat what's next", () => {
    const groups = [group("todo", [item("a"), item("b")], 9), group("notes", [item("c")])];
    expect(beyondNext(groups, [{ kind: "note", id: "a" }, { kind: "note", id: "c" }]).map((g) => [g.key, g.count, g.items.map((i) => i.id)])).toEqual([["todo", 8, ["b"]]]);
  });

  it("says once which apps didn't answer", () => {
    expect(merge(part({ failed: ["Money"] }), part({ failed: ["Emails", "Money"] })).failed).toEqual(["Money", "Emails"]);
  });
});

describe("yes and no", () => {
  it("Add moves it to its group", () => {
    const p = accepted(part({ might: [maybe("b")], groups: [group("notes", [item("a")], 5)] }), maybe("b"), "link");
    expect(p.might).toEqual([]);
    expect(p.groups[0].items.map((i) => [i.id, i.link_id])).toEqual([["b", "link"], ["a", null]]);
    expect(p.groups[0].count).toBe(6);
    expect(accepted(part({ might: [maybe("b")] }), maybe("b"), "link").groups[0].title).toBe("Notes");
  });

  it("Not this takes it off, and an empty group with it", () => {
    const p = without(part({ groups: [group("notes", [item("a")]), group("mail", [item("m"), item("n")])] }), { kind: "note", id: "a" });
    expect(p.groups.map((g) => [g.key, g.count])).toEqual([["mail", 2]]);
  });
});

it("says who will see an added thing, only when others have the page", () => {
  expect(whoSees([], [])).toBe("");
  expect(whoSees([], ["Ben"])).toBe("Only you will see it here");
  expect(whoSees(["Ben"], ["Ben", "Cat"])).toBe("Ben will see it too");
  expect(whoSees(["Ben", "Cat"], ["Ben", "Cat"])).toBe("Ben and Cat will see it too");
  expect(whoSees(["Ben", "Cat", "Dan", "Eve"], ["Ben", "Cat", "Dan", "Eve"])).toBe("Ben, Cat and 2 more will see it too");
});

it("counts days the way people do", () => {
  expect([-1, 0, 1, 5, 14, 90].map(inDays)).toEqual(["Overdue", "Today", "Tomorrow", "In 5 days", "In 2 weeks", "In 3 months"]);
});
