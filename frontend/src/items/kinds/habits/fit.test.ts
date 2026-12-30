import { describe, expect, it } from "vitest";

import { fits, rows } from "@/components/board/layout";

import { fitPage, fitTile, phoneHeight, tileHeight } from "./fit";

const lines = (n: number, across: number) => Math.ceil(n / across);
const used = (f: { across: number; size: number; shown: number }, n: number) => {
  const l = lines(f.shown < n ? f.shown + 1 : n, f.across);
  return l * (f.size + 45) - 10;
};

describe("the tile on the board", () => {
  // One, two and three columns of a board, as wide as they are inside.
  for (const [w, px] of [[1, 241], [2, 534], [3, 827]] as const) {
    it(`fits 1 to 24 habits, ${w} wide`, () => {
      for (let n = 1; n <= 24; n++) {
        const own = Math.min(w, 2);
        const h = rows(tileHeight(n, own));
        // One half row more is what the board may add at the end.
        for (const more of [0, 1]) {
          const room = 84 * (h + more) - 14 - 62;
          const f = fitTile(n, px, room);
          expect(f.size, `${n}`).toBeGreaterThanOrEqual(44);
          expect(used(f, n), `${n}`).toBeLessThanOrEqual(room);
          expect(f.across * (f.size + 14), `${n}`).toBeLessThanOrEqual(px);
          if (w > 1 || n <= 16) expect(f.shown, `${n}`).toBe(n);
          // No big empty part: what's left over is less than a line of circles.
          if (!more) expect(room - used(f, n), `${n}`).toBeLessThan(90);
        }
      }
    });
  }
  it("says how many more there are when they don't all go in", () => {
    const f = fitTile(24, 241, 84 * 3 - 76);
    expect(f.shown).toBe(f.across * 2 - 1);
    expect(fits(3)).toBeGreaterThan(0);
  });
  it("on a phone is as high as its circles", () => {
    for (let n = 1; n <= 24; n++) {
      const h = phoneHeight(n, 326);
      const f = fitTile(n, 326, h);
      expect(f.size, `${n}`).toBeGreaterThanOrEqual(44);
      expect(h - used(f, n), `${n}`).toBeLessThanOrEqual(24);
      expect(f.shown, `${n}`).toBe(n <= 20 ? n : 19);
    }
  });
});

describe("the page on a phone", () => {
  const cut = (top: number, names: number[], plus: { top: number; bottom: number }, end: number) => {
    const { size, gap } = fitPage(top, names, names.length, plus, end);
    let y = top;
    return names.reduce((sum, words) => {
      const from = y + size + 4;
      const to = from + words - 8;
      y = from + words + gap;
      return sum + Math.max(0, Math.min(to, plus.bottom) - Math.max(from, plus.top));
    }, 0);
  };
  it("cuts no words, on phones from 660 to 932 high", () => {
    for (let high = 660; high <= 932; high += 4) {
      const end = high - 78;
      expect(cut(227, [48, 48, 64, 48], { top: end - 76, bottom: end - 20 }, end), `${high}`).toBe(0);
    }
  });
  it("cuts no line of the list under them at the end of the view", () => {
    const below = [{ top: 82, bottom: 102 }, { top: 139, bottom: 159 }];
    const { size, gap } = fitPage(227, [48, 48, 48], 3, { top: 761, bottom: 817 }, 833, below);
    const ends = 227 + 3 * (size + 52) + 2 * gap;
    for (const b of below) expect(ends + b.bottom <= 833 || ends + b.top >= 833).toBe(true);
  });
  it("leaves them as they are when nothing is in the way", () => {
    expect(fitPage(227, [48], 1, { top: 690, bottom: 746 }, 766)).toEqual({ size: 92, gap: 22 });
  });
});
