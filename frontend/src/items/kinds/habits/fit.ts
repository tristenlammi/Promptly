/**
 * How the circles lie where there is only so much room: in the tile on the
 * board, and in the first view of the page on a phone. Plain numbers in and
 * out, so it can be tested.
 */

/** Under a circle in the tile: a little air and two lines of its name. */
const NAME = 35;
const GAP = 10;
/** What one with its name takes: four of them in the narrowest tile. */
const PLACE = 60;
/** No smaller, or a finger misses it. */
const LEAST = 44;
const MOST = 84;

export interface Fit {
  across: number;
  /** How wide a circle is. */
  size: number;
  /** How many habits show; with fewer than there are, one place says how many more. */
  shown: number;
}

/** As many beside each other as makes the circles largest, for ``n`` habits in ``w`` by ``h``. */
export function fitTile(n: number, w: number, h: number): Fit {
  const widest = Math.max(1, Math.floor(w / PLACE));
  let best: Fit | null = null;
  let most = -Infinity;
  for (let across = 1; across <= Math.min(n, widest); across++) {
    const lines = Math.ceil(n / across);
    const size = Math.min(MOST, Math.floor(w / across) - 14, Math.floor((h + GAP) / lines) - GAP - NAME);
    // Large ones first, then the room well used, then a last line that is full.
    const good = size - (h - lines * (size + NAME + GAP)) / 10 - (across * lines - n) / 10;
    if (size < LEAST || good <= most) continue;
    best = { across, size, shown: n };
    most = good;
  }
  if (best) return best;
  const lines = Math.max(1, Math.floor((h + GAP) / (LEAST + NAME + GAP)));
  const places = widest * lines;
  const size = Math.min(MOST, Math.floor(w / widest) - 14, Math.floor((h + GAP) / lines) - GAP - NAME);
  return { across: widest, size: Math.max(LEAST, size), shown: places >= n ? n : Math.max(1, places - 1) };
}

/** How high the circles want to be on the board, ``w`` columns wide: every one
 *  of them there, up to four lines. */
export function tileHeight(n: number, w: number): number {
  const lines = Math.min(4, Math.ceil(n / (w > 1 ? 8 : 4)));
  return lines * (46 + NAME + GAP) - GAP;
}

/** The tile on a phone is as high as what is in it: five beside each other, or
 *  two when it has half the width. */
export function phoneHeight(n: number, w: number): number {
  const across = w > 240 ? 5 : 2;
  const size = Math.min(w > 240 ? 60 : 48, Math.floor(w / Math.min(n, across)) - 14);
  const lines = Math.min(w > 240 ? 4 : 2, Math.ceil(n / across));
  return lines * (size + NAME + GAP) - GAP;
}

export interface Band {
  top: number;
  bottom: number;
}

/**
 * The page on a phone. Its round + lies over the third column, and the view
 * ends somewhere: neither should cut a word before you've scrolled. So the
 * circles are a little smaller or larger, and closer or further apart, until
 * the words lie clear. ``top`` and ``names`` are where the circles begin and
 * how high the words under each line are; ``plus`` and ``end`` in the same view.
 * ``below``: words further down, from the end of the circles.
 */
export function fitPage(top: number, names: number[], thirds: number, plus: Band | null, end: number, below: Band[] = []): { size: number; gap: number } {
  let best = { size: 92, gap: 22 };
  let least = Infinity;
  for (let size = 78; size <= 104; size += 2) {
    for (let gap = 12; gap <= 34; gap += 2) {
      let cut = 0;
      let y = top;
      names.forEach((words, i) => {
        const from = y + size + 4;
        // The last few pixels are air.
        const to = from + words - 8;
        // Only lines with a third habit in them lie under the +.
        if (plus && i < thirds) cut += Math.max(0, Math.min(to, plus.bottom) - Math.max(from, plus.top - 4));
        if (from < end && to > end) cut += Math.min(to - end, end - from) / 4;
        y = from + words + gap;
      });
      for (const b of below) {
        const from = y - gap + b.top;
        const to = y - gap + b.bottom;
        if (plus) cut += Math.max(0, Math.min(to, plus.bottom) - Math.max(from, plus.top)) / 2;
        if (from < end && to > end) cut += Math.min(to - end, end - from) / 4;
      }
      const cost = cut * 100 + Math.abs(size - 92) * 2 + Math.abs(gap - 22);
      if (cost < least) {
        least = cost;
        best = { size, gap };
      }
    }
  }
  return best;
}
