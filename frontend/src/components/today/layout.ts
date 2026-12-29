/**
 * Where the tiles of the board lie. They keep the person's order; a smaller
 * one that comes later fills a gap a bigger one left, and one with nothing
 * beside it takes that room too. Plain numbers in and out, so it can be tested.
 */

export interface Piece {
  key: string;
  /** Columns and half rows it would like. */
  w: number;
  h: number;
  /** May become wider when there is room beside it. */
  grows?: boolean;
}

export interface Place {
  col: number;
  row: number;
  w: number;
  h: number;
}

export function pack(pieces: Piece[], cols: number): { places: Record<string, Place>; rows: number } {
  const taken: (string | undefined)[][] = [];
  const at = (r: number, c: number) => taken[r]?.[c];
  const free = (row: number, col: number, w: number, h: number) => {
    for (let r = row; r < row + h; r++) for (let c = col; c < col + w; c++) if (at(r, c)) return false;
    return true;
  };
  const take = (key: string, row: number, col: number, w: number, h: number) => {
    for (let r = row; r < row + h; r++) for (let c = col; c < col + w; c++) (taken[r] ??= [])[c] = key;
  };
  const places: Record<string, Place> = {};
  for (const p of pieces) {
    const w = Math.min(p.w, cols);
    search: for (let row = 0; ; row++) {
      for (let col = 0; col + w <= cols; col++) {
        if (!free(row, col, w, p.h)) continue;
        take(p.key, row, col, w, p.h);
        places[p.key] = { col, row, w, h: p.h };
        break search;
      }
    }
  }
  // Nothing beside it, all the way down: the room is its own. At most twice as wide.
  for (const p of pieces) {
    const me = places[p.key];
    const most = Math.min(cols, Math.max(2, p.w * 2 - 1));
    while (p.grows && me.w < most && me.col + me.w < cols && free(me.row, me.col + me.w, 1, me.h)) {
      take(p.key, me.row, me.col + me.w, 1, me.h);
      me.w++;
    }
  }
  // A little room left below it, before the next tile or the end: it reaches down to that.
  const rows = taken.length;
  for (const p of pieces) {
    const me = places[p.key];
    if (me.h < 2 || me.row + me.h >= rows || !free(me.row + me.h, me.col, me.w, 1)) continue;
    take(p.key, me.row + me.h, me.col, me.w, 1);
    me.h++;
  }
  return { places, rows };
}

const GAP = 14;
/** Half the smallest tile, without the gap in it. */
const ROW = 70;

/** A row of the board is 70 px and 14 between; a tile keeps 56 for its edge and its name. */
export const fits = (h: number, px = 42) => Math.max(1, Math.floor((84 * h - 70) / px));
/** The rows for this many pixels of content. */
export const rows = (px: number) => Math.min(6, Math.max(2, Math.ceil((px + 70) / 84)));
/** The rows for a list: half of them when it lies in two columns. */
export const listRows = (n: number, px = 42, extra = 0) => (w: number) => rows(Math.ceil(n / w) * px + extra);

/** How many columns there are, and how wide the board is. On a big screen no
 *  more of them than it takes to see everything at once: a few tiles stay
 *  together in the middle, and fifteen use the room. */
export function shapeOf(pieces: Piece[], width: number, height: number): { cols: number; max: number } {
  if (width < 720) return { cols: 2, max: width };
  const most = Math.max(2, Math.min(6, Math.floor((width + GAP) / (256 + GAP))));
  let cols = Math.min(4, most);
  const fits = (n: number) => pack(pieces, n).rows * (ROW + GAP) <= height;
  while (cols < most && !fits(cols)) cols++;
  const cell = Math.max(279, Math.min(330, width * 0.158));
  return { cols, max: Math.round(cols * cell + (cols - 1) * GAP) };
}

/** Puts `key` where `to` is. */
export function moved(order: string[], key: string, to: string): string[] {
  const at = order.indexOf(to);
  const from = order.indexOf(key);
  if (at < 0 || from < 0 || at === from) return order;
  const next = order.filter((k) => k !== key);
  next.splice(at, 0, key);
  return next;
}

/** ``shown`` in its new order, put back into the places it had among all of them. */
export function merged(all: string[], shown: string[]): string[] {
  const next = [...shown];
  return all.map((k) => (shown.includes(k) ? next.shift()! : k));
}

/** The person's order over the one it comes in: what they never placed (a new
 *  kind of tile) goes where it would have been, after the one before it. */
export function ordered(all: string[], saved: string[]): string[] {
  const out = saved.filter((k) => all.includes(k));
  all.forEach((k, i) => {
    if (out.includes(k)) return;
    const before = all.slice(0, i).reverse().find((x) => out.includes(x));
    out.splice(before ? out.indexOf(before) + 1 : 0, 0, k);
  });
  return out;
}
