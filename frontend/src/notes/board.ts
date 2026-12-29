/**
 * Which notes are on the board, which are put away, and in what order. The
 * same rule as the server's (``backend/app/notes/board.py``), worked out here
 * so a note moves at once, also without a connection.
 *
 * On the board: your shopping list, what you keep at hand (pinned), and what
 * something happened to in the last two weeks, unless you put it away since.
 * Everything else lies in the drawers, one for each label.
 */
import type { Note, NoteLabel } from "./types";

export const DAYS = 14;
const DAY = 86_400_000;

const time = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : 0);

/** Since when it has a reason to be on the board (0: it was never put there). */
const touched = (n: Note) => Math.max(time(n.updated_at), time(n.board_at));

export function onBoard(n: Note, now = Date.now()): boolean {
  if (n.archived || n.trashed_at) return false;
  if (n.pinned || n.shopping) return true;
  const away = time(n.away_at);
  const at = touched(n);
  if (at > now - DAYS * DAY && away < at) return true;
  // Its reminder is due within a day, or was.
  const due = n.reminder?.at ? time(n.reminder.at) - DAY : 0;
  return !!due && due <= now && away < due;
}

/** When it leaves by itself, if nothing happens to it (null: it stays). */
export function leavesAt(n: Note): Date | null {
  return n.pinned || n.shopping ? null : new Date(touched(n) + DAYS * DAY);
}

export const newestFirst = (a: Note, b: Note) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id);

/** The shopping list, what is kept at hand in your order, then the newest change. */
export function boardOrder(a: Note, b: Note): number {
  return (
    Number(!!b.shopping) - Number(!!a.shopping) ||
    Number(b.pinned) - Number(a.pinned) ||
    (a.pinned && b.pinned ? a.position - b.position : 0) ||
    newestFirst(a, b)
  );
}

export interface Drawer {
  /** The label's id (null: the drawer for what has none). */
  id: string | null;
  name: string;
  color: string | null;
  /** Newest first. */
  notes: Note[];
}

/** What is put away: a drawer for each label (also when all of it is on the
 *  board), and a note with two labels is in both. */
export function drawersOf(notes: Note[], now = Date.now()): Drawer[] {
  const by = new Map<string, Drawer>();
  const rest: Note[] = [];
  for (const n of [...notes].sort(newestFirst)) {
    if (n.archived || n.trashed_at) continue;
    const away = !onBoard(n, now);
    if (away && !n.labels.length) rest.push(n);
    for (const l of n.labels) {
      const key = l.id || `~${l.name.toLowerCase()}`;
      const d = by.get(key) ?? { id: key, name: l.name, color: l.color, notes: [] };
      if (away) d.notes.push(n);
      by.set(key, d);
    }
  }
  const out = [...by.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  if (rest.length) out.push({ id: null, name: out.length ? "Everything else" : "Older notes", color: null, notes: rest });
  return out;
}

/** Every label on your notes, by name. */
export function labelsOf(notes: Note[]): NoteLabel[] {
  const seen = new Map<string, NoteLabel>();
  for (const n of notes) for (const l of n.labels) seen.set(l.id || `~${l.name.toLowerCase()}`, l);
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "Today", "Yesterday", "Tuesday", "12 January", "12 January 2025". */
export function quietDate(iso: string | Date, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const days = Math.round((day0(now) - day0(d)) / DAY);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "long", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

export interface Month {
  key: string;
  name: string;
  notes: Note[];
}

/** Notes by the month they last changed, newest first. */
export function monthsOf(notes: Note[], now = new Date()): Month[] {
  const out: Month[] = [];
  for (const n of [...notes].sort(newestFirst)) {
    const d = new Date(n.updated_at);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    let m = out[out.length - 1];
    if (m?.key !== key) {
      const same = d.getFullYear() === now.getFullYear();
      m = { key, name: d.toLocaleDateString(undefined, { month: "long", ...(same ? {} : { year: "numeric" }) }), notes: [] };
      out.push(m);
    }
    m.notes.push(n);
  }
  return out;
}
