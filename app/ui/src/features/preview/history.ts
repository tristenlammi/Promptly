/*
 * The panel's own back/forward list: the frame's history cannot be read across origins, so
 * only the addresses the person chose here are in it.
 */
export interface NavHistory {
  entries: string[];
  index: number;
}

/** Most addresses kept. */
export const MAX_HISTORY = 50;

export const emptyHistory: NavHistory = { entries: [], index: -1 };

export function current(h: NavHistory): string | null {
  return h.entries[h.index] ?? null;
}

/** Goes to a new address: what was ahead is dropped; the same address twice in a row is one. */
export function visit(h: NavHistory, url: string): NavHistory {
  if (current(h) === url) return h;
  const entries = [...h.entries.slice(0, h.index + 1), url].slice(-MAX_HISTORY);
  return { entries, index: entries.length - 1 };
}

export function canBack(h: NavHistory): boolean {
  return h.index > 0;
}

export function canForward(h: NavHistory): boolean {
  return h.index >= 0 && h.index < h.entries.length - 1;
}

export function back(h: NavHistory): NavHistory {
  return canBack(h) ? { ...h, index: h.index - 1 } : h;
}

export function forward(h: NavHistory): NavHistory {
  return canForward(h) ? { ...h, index: h.index + 1 } : h;
}
