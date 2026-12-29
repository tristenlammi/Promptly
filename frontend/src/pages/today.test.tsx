import { describe, expect, it } from "vitest";

import { merged, moved, ordered, pack, shapeOf, type Piece } from "@/components/today/layout";
import { lookOf, outside } from "./StartPage";

const one = (key: string, over: Partial<Piece> = {}): Piece => ({ key, w: 1, h: 1, ...over });

describe("where the tiles lie", () => {
  it("lets a tile reach down over a little room left under it", () => {
    const { places } = pack([one("a", { h: 2 }), one("b", { h: 3 }), one("wide", { w: 2, h: 2 })], 2);
    expect(places.a.h).toBe(3);
    expect(places.wide.row).toBe(3);
  });

  it("keeps the order, and lets a later small one fill a gap", () => {
    const { places, rows } = pack([one("day", { w: 2 }), one("a", { h: 2 }), one("wide", { w: 2 }), one("b"), one("c")], 4);
    expect(places.day).toEqual({ col: 0, row: 0, w: 2, h: 1 });
    expect(places.a).toEqual({ col: 2, row: 0, w: 1, h: 2 });
    expect(places.wide).toMatchObject({ col: 0, row: 1 });
    expect(places.b).toMatchObject({ col: 3, row: 0 });
    expect(places.c).toMatchObject({ col: 3, row: 1 });
    expect(rows).toBe(2);
  });

  it("never lays two on the same spot, and nothing wider than the board", () => {
    const pieces = Array.from({ length: 24 }, (_, i) => one(`t${i}`, { w: (i % 3) + 1, h: (i % 4) + 1, grows: i % 2 === 0 }));
    for (const cols of [2, 3, 4, 6]) {
      const seen = new Set<string>();
      for (const p of Object.values(pack(pieces, cols).places)) {
        expect(p.col + p.w).toBeLessThanOrEqual(cols);
        for (let r = p.row; r < p.row + p.h; r++)
          for (let c = p.col; c < p.col + p.w; c++) {
            expect(seen.has(`${r}.${c}`)).toBe(false);
            seen.add(`${r}.${c}`);
          }
      }
    }
  });

  it("gives the room beside a tile to it, but not without end", () => {
    const { places } = pack([one("a", { grows: true })], 4);
    expect(places.a.w).toBe(2);
    expect(pack([one("a")], 4).places.a.w).toBe(1);
  });

  it("uses more columns on a big screen only when there is something to put in them", () => {
    const few = [one("day", { w: 2 }), one("a"), one("b")];
    const many = Array.from({ length: 20 }, (_, i) => one(`t${i}`, { h: 4 }));
    expect(shapeOf(few, 2500, 1200).cols).toBe(4);
    expect(shapeOf(many, 2500, 1200).cols).toBe(6);
    expect(shapeOf(many, 1224, 700).cols).toBe(4);
    expect(shapeOf(many, 360, 700).cols).toBe(2);
  });

  it("moves one, and the ones that are not showing keep their places", () => {
    expect(moved(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
    expect(moved(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(merged(["a", "x", "b", "y", "c"], ["c", "a", "b"])).toEqual(["c", "x", "a", "y", "b"]);
  });

  it("puts a new kind of tile where it would have been", () => {
    expect(ordered(["a", "b", "c", "d"], ["d", "b"])).toEqual(["a", "d", "b", "c"]);
    expect(ordered(["a", "b"], [])).toEqual(["a", "b"]);
    expect(ordered(["a", "b"], ["gone", "b", "a"])).toEqual(["b", "a"]);
  });
});

describe("the start page of the desktop app's browser", () => {
  it("takes only a colour as a colour", () => {
    expect(lookOf("?dark=1&bg=1a1b1c")).toEqual({ dark: true, bg: "#1a1b1c" });
    expect(lookOf("?bg=red;x")).toEqual({ dark: undefined, bg: undefined });
  });

  it("opens an app as its own page, and leaves the rest alone", () => {
    const id = "0b0e7a52-1111-4222-8333-444455556666";
    expect(outside(`/apps/tasks/${id}?tab=settings`)).toBe(`/app/${id}/?tab=settings`);
    expect(outside(`/apps/tasks/${id}`)).toBe(`/app/${id}/`);
    expect(outside("/apps/store")).toBe("/apps/store");
    expect(outside("/calendar?event=5")).toBe("/calendar?event=5");
  });
});
