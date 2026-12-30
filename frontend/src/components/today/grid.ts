/**
 * The board as the person laid it out: every tile at a place of its own, in
 * cells. Gaps stay where they were left, and a tile that is put down or made
 * bigger moves only what is in its way. Plain numbers in and out, so it can
 * be tested. A board nobody has touched arranges itself (``layout.ts``).
 */

import { pack, type Place } from "./layout";

export interface Cell {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Grid = Record<string, Cell>;

/** How large a tile can be, in cells. The least height may depend on how wide it is. */
export interface Limits {
  w: number;
  h: number | ((w: number) => number);
  mostW: number;
  mostH: number;
}

/** Each screen has a layout of its own: a phone can't show a computer's. */
export type Screen = "wide" | "narrow" | "phone";
export type Saved = Partial<Record<Screen, Record<string, [number, number, number, number]>>>;

export const GAP = 14;
/** A cell is this high, with the gap under it. Three of them side by side are one narrow tile. */
export const ROW = 84;

export const hits = (a: Cell, b: Cell) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
export const bottomOf = (g: Grid) => Object.values(g).reduce((n, c) => Math.max(n, c.y + c.h), 0);
export const rightOf = (g: Grid) => Object.values(g).reduce((n, c) => Math.max(n, c.x + c.w), 0);
export const leastH = (l: Limits, w: number) => (typeof l.h === "function" ? l.h(w) : l.h);
/** As one reads: line by line. */
export const inOrder = (g: Grid) => Object.keys(g).sort((a, b) => g[a].y - g[b].y || g[a].x - g[b].x);

const open = (c: Cell, others: Cell[]) => !others.some((o) => hits(c, o));

/** The first place it fits, from the top. */
export function firstFree(g: Grid, w: number, h: number, cols: number): Cell {
  const all = Object.values(g);
  const wide = Math.min(w, cols);
  for (let y = 0; ; y++)
    for (let x = 0; x + wide <= cols; x++) {
      const c = { x, y, w: wide, h };
      if (open(c, all)) return c;
    }
}

/** The free place nearest to where it is. */
function nearest(from: Cell, others: Cell[], cols: number, end: number): Cell {
  let best: Cell | null = null;
  let least = Infinity;
  for (let y = 0; y <= end; y++) {
    if (Math.abs(y - from.y) >= least) continue;
    for (let x = 0; x + from.w <= cols; x++) {
      // Down a little sooner than up: that is where room is expected.
      const far = Math.abs(x - from.x) + Math.abs(y - from.y) + (y < from.y ? 0.1 : 0);
      if (far < least && open({ ...from, x, y }, others)) [best, least] = [{ ...from, x, y }, far];
    }
  }
  return best ?? { ...from, y: end };
}

/** Further than this, and you'd have to look for it. */
const FAR = 8;
/** How much has moved. One tile that jumps out of sight is worse than a few that shift a little. */
const moves = (before: Grid, after: Grid) => Object.keys(after).reduce((n, k) => n + (Math.abs(after[k].x - before[k].x) + Math.abs(after[k].y - before[k].y)) ** 2, 0);

/** Everything under it goes down, as far as it must and no further. */
function down(g: Grid, first: string[]): Grid {
  const out: Grid = {};
  const rest = inOrder(g).filter((k) => !first.includes(k));
  for (const k of [...first, ...rest]) {
    const c = { ...g[k] };
    for (let hit; (hit = Object.values(out).find((o) => hits(c, o))); ) c.y = hit.y + hit.h;
    out[k] = c;
  }
  return out;
}

/**
 * Puts ``key`` at ``to``. What lies there makes way: into the room nearest to
 * it, or down, whichever is the smaller change. Everything else stays.
 */
export function put(g: Grid, key: string, to: Cell, cols: number): Grid {
  const next = { ...g, [key]: to };
  const inWay = inOrder(g).filter((k) => k !== key && hits(g[k], to));
  if (!inWay.length) return next;
  const end = Math.max(bottomOf(g), to.y + to.h);
  const aside: Grid = { ...next };
  const lies = Object.keys(next).filter((k) => !inWay.includes(k)).map((k) => next[k]);
  for (const k of inWay) lies.push((aside[k] = nearest(g[k], lies, cols, end + g[k].h)));
  const under = down(next, [key]);
  const before = { ...g, [key]: to };
  // Trading places with a neighbour comes before pushing a column down.
  // But nothing jumps out of sight for it.
  const far = inWay.some((k) => Math.abs(aside[k].x - g[k].x) + Math.abs(aside[k].y - g[k].y) > FAR);
  return far || moves(before, under) * 2 < moves(before, aside) ? under : aside;
}

/** Makes sense of a layout, whatever it says: nothing outside, too small or on top of another. */
export function tidy(g: Grid, limits: (key: string) => Limits, cols: number): Grid {
  const out: Grid = {};
  for (const [k, c] of Object.entries(g)) {
    const l = limits(k);
    const w = Math.min(cols, Math.max(l.w, Math.min(l.mostW, c.w)));
    out[k] = { x: Math.max(0, Math.min(c.x, cols - w)), y: Math.max(0, c.y), w, h: Math.max(leastH(l, w), Math.min(l.mostH, c.h)) };
  }
  return down(out, []);
}

/** The same tiles in the same order on a board with fewer columns. */
export function flow(g: Grid, cols: number): Grid {
  const pieces = inOrder(g).map((key) => ({ key, w: Math.min(g[key].w, cols), h: g[key].h }));
  return ofPlaces(pack(pieces, cols).places, 1);
}

/** What ``layout.ts`` worked out, in cells: ``by`` of them to its column. */
export function ofPlaces(places: Record<string, Place>, by: number, x = 0): Grid {
  return Object.fromEntries(Object.entries(places).map(([k, p]) => [k, { x: x + p.col * by, y: p.row, w: p.w * by, h: p.h }]));
}

export const read = (s: Saved[Screen]): Grid => Object.fromEntries(Object.entries(s ?? {}).map(([k, [x, y, w, h]]) => [k, { x, y, w, h }]));
export const write = (g: Grid): NonNullable<Saved[Screen]> => Object.fromEntries(Object.entries(g).map(([k, c]) => [k, [c.x, c.y, c.w, c.h]]));

export type Corner = "nw" | "ne" | "sw" | "se";

/** A tile pulled by a corner to (px, py), in cells and parts of them: the opposite corner stays. */
export function pulled(from: Cell, corner: Corner, px: number, py: number, l: Limits, cols: number): Cell {
  const [right, bottom] = [from.x + from.w, from.y + from.h];
  const west = corner.endsWith("w");
  const north = corner.startsWith("n");
  const within = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));
  const w = within(west ? right - px : px - from.x, l.w, Math.min(l.mostW, west ? right : cols - from.x));
  const h = within(north ? bottom - py : py - from.y, leastH(l, Math.round(w)), Math.max(leastH(l, Math.round(w)), Math.min(l.mostH, north ? bottom : 999)));
  return { x: west ? right - w : from.x, y: north ? Math.max(0, bottom - h) : from.y, w, h };
}

export const snapped = (c: Cell): Cell => {
  const [w, h] = [Math.round(c.w), Math.round(c.h)];
  return { x: Math.round(c.x + c.w) - w, y: Math.round(c.y + c.h) - h, w, h };
};

/** A tile on a board this wide that is as wide as the smallest one was. */
const cellOf = (width: number) => (Math.max(279, Math.min(330, width * 0.158)) + GAP) / 3;

/** Which layout goes for a board this wide, and how many cells there are across. */
export function screenOf(width: number): { screen: Screen; cols: number } {
  if (width < 720) return { screen: "phone", cols: 4 };
  const cols = Math.floor((width + GAP) / cellOf(width) + 0.01);
  if (width < 960) return { screen: "narrow", cols: cols < 8 ? 6 : 9 };
  return { screen: "wide", cols };
}

/** How much of the grid shows when nobody is moving anything, so that it lies
 *  in the middle: ``cols`` cells from ``from`` on, ``max`` pixels wide. */
export function viewOf(g: Grid, width: number, editing: boolean): { from: number; cols: number; max: number } {
  const { screen, cols } = screenOf(width);
  if (screen !== "wide") return { from: 0, cols: Math.max(cols, rightOf(g)), max: width };
  const right = rightOf(g);
  const left = Object.values(g).reduce((n, c) => Math.min(n, c.x), Infinity);
  const least = Math.min(12, cols);
  let [from, show] = [0, Math.max(cols, right)];
  if (!editing) {
    from = right <= least ? 0 : Math.max(0, Math.min(left, right - least));
    show = Math.max(least, right - from);
  }
  return { from, cols: show, max: Math.round(Math.min(width, show * cellOf(width) - GAP)) };
}

/** Does a computer's layout go on a board this wide, without its tiles getting too narrow to read? */
export const roomFor = (g: Grid, width: number) => rightOf(g) * 88 - GAP <= width;
