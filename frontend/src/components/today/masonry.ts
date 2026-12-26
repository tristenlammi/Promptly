/**
 * Where the cards of a page of cards lie: each in the column that is free
 * first, in the person's order, a wide one over two. No gaps, whatever their
 * heights are.
 */

export interface Piece {
  key: string;
  height: number;
  wide?: boolean;
}

export interface Spot {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function columnsFor(width: number): number {
  return width >= 1040 ? 3 : width >= 560 ? 2 : 1;
}

export function place(pieces: Piece[], width: number, gap: number, cols = columnsFor(width)): { spots: Record<string, Spot>; height: number } {
  const one = (width - gap * (cols - 1)) / cols;
  const ends = Array<number>(cols).fill(0);
  const spots: Record<string, Spot> = {};
  for (const p of pieces) {
    const span = p.wide && cols > 1 ? 2 : 1;
    let at = 0;
    let top = Infinity;
    for (let c = 0; c + span <= cols; c++) {
      const from = Math.max(...ends.slice(c, c + span));
      // A hair lower is not worth going a column further to the right.
      if (from < top - 1) [at, top] = [c, from];
    }
    spots[p.key] = { x: at * (one + gap), y: top, w: one * span + gap * (span - 1), h: p.height };
    // A card that has nothing to say takes no room.
    for (let c = at; c < at + span; c++) ends[c] = p.height > 0 ? top + p.height + gap : top;
  }
  return { spots, height: Math.max(0, Math.max(...ends) - gap) };
}

/** The card a point is on, or the last one when it is below them all. */
export function under(spots: Record<string, Spot>, order: string[], x: number, y: number): string | null {
  const on = order.find((k) => {
    const s = spots[k];
    return s && s.h > 0 && x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h;
  });
  if (on) return on;
  // Of the ones above or below the point: between two columns there are none.
  const column = order.map((k) => spots[k]).filter((s) => s && x >= s.x && x <= s.x + s.w);
  return column.length && column.every((s) => s && y > s.y + s.h) ? (order[order.length - 1] ?? null) : null;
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
