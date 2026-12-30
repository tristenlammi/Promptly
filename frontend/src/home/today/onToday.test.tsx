import { describe, expect, it } from "vitest";

import type { TodayHome } from "@/api/home";

import { entryOf, sameCard } from "./onToday";
import { homeTiles } from "./tiles";

const LAMP = { type: "device", size: "s", key: "b1/light.lamp", title: "Lamp" } as const;

describe("a home's card on Today", () => {
  it("gets an id of its own that the server takes, and keeps only what it shows", () => {
    const it1 = entryOf("h1", { ...LAMP, id: "w1", at: { wide: [0, 0, 3, 2] } } as never, []);
    expect(it1.id).toMatch(/^home-[a-z0-9]{1,16}$/);
    expect(it1).toEqual({ id: it1.id, home: "h1", widget: { id: "card", ...LAMP } });
    expect(entryOf("h1", LAMP, [it1.id]).id).not.toBe(it1.id);
  });

  it("is the same card wherever it was put, by what it shows", () => {
    expect(sameCard(LAMP, { ...LAMP, size: "l", title: "x", key: "b2/light.lamp" })).toBe(true);
    expect(sameCard(LAMP, { ...LAMP, key: "b1/light.other" })).toBe(false);
    expect(sameCard({ type: "room", size: "s", area: "a" }, { type: "room", size: "l", area: "a" })).toBe(true);
    expect(sameCard({ type: "group", size: "s", items: ["a", "b"] }, { type: "group", size: "s", items: ["a"] })).toBe(false);
  });

  it("is a tile like any other: a name, a size and limits, before anything of the home is there", () => {
    const list: TodayHome[] = [{ id: "home-a", home: "h1", widget: { id: "card", ...LAMP } }, { id: "home-b", home: "h1", widget: { id: "card", type: "doors", size: "s" } }];
    const tiles = homeTiles(list, () => undefined);
    expect(tiles.map((t) => [t.key, t.label, t.w, t.h])).toEqual([["home-a", "Lamp", 1, 2], ["home-b", "Doors and locks", 1, 2]]);
    expect(tiles.every((t) => t.limits && t.phone)).toBe(true);
    expect(homeTiles([], () => undefined)).toEqual([]);
  });
});
