/**
 * The width of the project page's right panel (Crew, Preview, Files) on a
 * wide screen: dragged by its edge, remembered in this browser per person.
 * Pure functions plus a guarded read and write of ``localStorage``.
 */

/** The narrowest the panel goes. */
export const PANEL_MIN = 300;
/** The conversation always keeps at least this much. */
export const CHAT_MIN = 420;
/** The width to start from, and what a double-click goes back to. */
export const PANEL_DEFAULT = 400;
/** A keyboard arrow moves it by this much (Shift: four times). */
export const PANEL_STEP = 24;

/** ``width`` kept between the panel's least and what leaves the conversation its least, for a page ``total`` wide. */
export function clampWidth(width: number, total: number): number {
  const max = Math.max(PANEL_MIN, total - CHAT_MIN);
  if (!Number.isFinite(width)) return Math.min(PANEL_DEFAULT, max);
  return Math.round(Math.min(max, Math.max(PANEL_MIN, width)));
}

/** "Nearly the whole width": all of it but the conversation's least. */
export function widestWidth(total: number): number {
  return clampWidth(total - CHAT_MIN, total);
}

const key = (userId: string | null | undefined) => `promptly.projects.panel-width.${userId || "me"}`;

/** The width this person last left the panel at, or null. Never throws (private windows, blocked storage). */
export function loadWidth(userId?: string | null): number | null {
  try {
    const raw = window.localStorage.getItem(key(userId));
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** Keep the width for next time. Never throws; it is only a convenience. */
export function saveWidth(width: number, userId?: string | null): void {
  try {
    window.localStorage.setItem(key(userId), String(Math.round(width)));
  } catch {
    // Storage not available: the panel starts at its default next time.
  }
}

/** The width a key press gives: arrows left (wider) and right (narrower), Home (narrowest), End (widest). null: not a key for it. */
export function keyWidth(key: string, shift: boolean, width: number, total: number): number | null {
  const step = shift ? PANEL_STEP * 4 : PANEL_STEP;
  if (key === "ArrowLeft") return clampWidth(width + step, total);
  if (key === "ArrowRight") return clampWidth(width - step, total);
  if (key === "Home") return clampWidth(PANEL_MIN, total);
  if (key === "End") return widestWidth(total);
  return null;
}
