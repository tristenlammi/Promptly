import { describe, expect, it } from "vitest";

import { suggestionsIn } from "@/components/today/Suggestions";
import { bottomOf, firstFree, flow, hits, inOrder, pulled, put, read, screenOf, snapped, tidy, viewOf, write, type Cell, type Grid, type Limits } from "./grid";

const at = (x: number, y: number, w: number, h: number): Cell => ({ x, y, w, h });
const limits: Limits = { w: 2, h: 2, mostW: 12, mostH: 10 };
const clear = (g: Grid) => {
  const all = Object.values(g);
  return all.every((a, i) => all.every((b, j) => i === j || !hits(a, b)));
};

describe("a tile that is put down", () => {
  const board: Grid = { a: at(0, 0, 3, 2), b: at(3, 0, 3, 2), c: at(0, 2, 6, 3), d: at(9, 0, 3, 4) };

  it("goes where it is put, and nothing else moves while nothing is in the way", () => {
    expect(put(board, "a", at(6, 6, 3, 2), 12)).toEqual({ ...board, a: at(6, 6, 3, 2) });
  });

  it("leaves the gap it came from", () => {
    const g = put(board, "a", at(6, 0, 3, 2), 12);
    expect(g.b).toEqual(board.b);
    expect(g.c).toEqual(board.c);
  });

  it("trades places with one of its size", () => {
    const g = put(board, "a", at(3, 0, 3, 2), 12);
    expect(g.a).toEqual(at(3, 0, 3, 2));
    // Into the room beside it, which is as near as the one that was left.
    expect(g.b.y).toBe(0);
    expect(clear(g)).toBe(true);
    expect(g.c).toEqual(board.c);
  });

  it("pushes a full column down only as far as it must", () => {
    const column: Grid = { a: at(0, 0, 4, 2), b: at(0, 2, 4, 2), c: at(0, 4, 4, 2) };
    const g = put(column, "a", at(0, 0, 4, 3), 4);
    expect(g).toEqual({ a: at(0, 0, 4, 3), b: at(0, 3, 4, 2), c: at(0, 5, 4, 2) });
  });

  it("pushes the column down before one jumps out of sight", () => {
    const g: Grid = { big: at(0, 0, 6, 3), low: at(0, 3, 6, 9), side: at(6, 0, 6, 12), small: at(0, 12, 3, 3) };
    const next = put(g, "small", at(0, 0, 3, 3), 12);
    expect(next.big).toEqual(at(0, 3, 6, 3));
    expect(next.low.y).toBe(6);
    expect(next.side).toEqual(g.side);
  });

  it("never lays two on one spot", () => {
    let g: Grid = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`t${i}`, at((i % 4) * 3, Math.floor(i / 4) * 3, 3, 3)]));
    for (let i = 0; i < 200; i++) {
      const key = `t${(i * 5) % 14}`;
      const w = 2 + ((i * 7) % 5);
      g = put(g, key, at((i * 3) % (13 - w), (i * 11) % 12, w, 2 + (i % 4)), 12);
      expect(clear(g)).toBe(true);
      expect(Object.values(g).every((c) => c.x >= 0 && c.x + c.w <= 12 && c.y >= 0)).toBe(true);
    }
    // It stays about as high as it has to be.
    expect(bottomOf(g)).toBeLessThan(40);
  });
});

describe("a corner that is pulled", () => {
  const c = at(3, 2, 3, 3);
  it("moves that corner, and the one opposite stays", () => {
    expect(snapped(pulled(c, "se", 8.1, 6.8, limits, 12))).toEqual(at(3, 2, 5, 5));
    expect(snapped(pulled(c, "nw", 1.2, 0.9, limits, 12))).toEqual(at(1, 1, 5, 4));
    expect(snapped(pulled(c, "ne", 7, 1, limits, 12))).toEqual(at(3, 1, 4, 4));
    expect(snapped(pulled(c, "sw", 2, 7, limits, 12))).toEqual(at(2, 2, 4, 5));
  });
  it("stops at its smallest, its largest and the edge", () => {
    expect(snapped(pulled(c, "se", 0, 0, limits, 12))).toEqual(at(3, 2, 2, 2));
    expect(snapped(pulled(c, "nw", 99, 99, limits, 12))).toEqual(at(4, 3, 2, 2));
    expect(snapped(pulled(c, "se", 99, 99, limits, 12))).toEqual(at(3, 2, 9, 10));
    expect(snapped(pulled(c, "nw", -9, -9, limits, 12))).toEqual(at(0, 0, 6, 5));
    expect(snapped(pulled(c, "se", 5, 3, { ...limits, h: (w) => (w > 2 ? 3 : 4) }, 12))).toEqual(at(3, 2, 2, 4));
  });
});

describe("a layout that was kept", () => {
  it("is read as it was written", () => {
    const g = { a: at(0, 0, 3, 2), b: at(3, 1, 4, 5) };
    expect(read(write(g))).toEqual(g);
    expect(read(undefined)).toEqual({});
  });
  it("is made right when it makes no sense, or a tile needs more room now", () => {
    const g = tidy({ a: at(0, 0, 3, 1), b: at(0, 1, 30, 3), c: at(40, 0, 3, 2) }, () => limits, 12);
    expect(clear(g)).toBe(true);
    expect(g.a.h).toBe(2);
    expect(g.b.w).toBe(12);
    expect(g.c.x).toBe(9);
  });
  it("is laid out again in the same order where there is less room", () => {
    const g = flow({ day: at(0, 0, 9, 2), b: at(9, 0, 3, 2), a: at(0, 2, 3, 4), c: at(3, 2, 6, 4) }, 6);
    expect(clear(g)).toBe(true);
    expect(inOrder(g)[0]).toBe("day");
    expect(Object.values(g).every((c) => c.x + c.w <= 6)).toBe(true);
  });
  it("puts a new tile in the first gap", () => {
    expect(firstFree({ a: at(0, 0, 3, 2), b: at(6, 0, 6, 2) }, 3, 2, 12)).toEqual(at(3, 0, 3, 2));
    expect(firstFree({ a: at(0, 0, 12, 2) }, 3, 2, 12)).toEqual(at(0, 2, 3, 2));
  });
});

describe("how much of it shows", () => {
  it("has more cells on a bigger screen", () => {
    expect(screenOf(362)).toEqual({ screen: "phone", cols: 4 });
    expect(screenOf(800).screen).toBe("narrow");
    expect(screenOf(1158)).toEqual({ screen: "wide", cols: 12 });
    expect(screenOf(2504).cols).toBeGreaterThan(18);
  });
  it("lies in the middle, and opens up to the whole width while it is changed", () => {
    const g = { a: at(3, 0, 6, 2), b: at(9, 0, 6, 2) };
    expect(viewOf(g, 1864, false)).toMatchObject({ from: 3, cols: 12 });
    expect(viewOf(g, 1864, true)).toMatchObject({ from: 0, cols: 18 });
    expect(viewOf({ a: at(0, 0, 3, 2) }, 1864, false).cols).toBe(12);
    expect(viewOf(g, 362, true)).toMatchObject({ from: 0, max: 362 });
  });
});

describe("suggestions", () => {
  it("show from one to five, by how high the tile is", () => {
    const n = (h: number, cells = 3) => suggestionsIn({ h, cells, set: true });
    expect([2, 3, 4, 5, 6].map((h) => n(h))).toEqual([1, 2, 3, 4, 5]);
    expect([2, 3, 4].map((h) => n(h, 6))).toEqual([1, 3, 5]);
    expect(suggestionsIn({ h: 2, cells: 3, set: false })).toBe(3);
  });
});
