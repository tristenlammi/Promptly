/** The way through the shop: the aisles there is something to get in, in the
 *  order of your shop, each with what was to be got there when you came in. */
import { aisleName, orderOf } from "./aisles";
import { aisleFor } from "./lists";
import { grouped } from "./ops";
import type { Note, NoteItem } from "./types";

export interface Lane {
  key: string;
  name: string;
  items: NoteItem[];
  left: number;
}

/** ``seen``: lines that were to be got at some moment since you came in. What
 *  lay in the basket before that isn't shown again. */
export function lanesOf(note: Note, seen: ReadonlySet<string>): Lane[] {
  const by = new Map<string, NoteItem[]>();
  const items = grouped(note.items).filter((i) => i.text.trim() && (seen.has(i.id) || !i.checked));
  for (const i of items) {
    const key = aisleFor((i.parent_id && items.find((p) => p.id === i.parent_id)) || i);
    by.set(key, [...(by.get(key) ?? []), i]);
  }
  const order = orderOf(note);
  return [...by]
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([key, list]) => ({ key, name: aisleName(key), items: list, left: list.filter((i) => !i.checked).length }));
}

/** The next aisle with something to get, going round; null when there is none. */
export function nextLane(lanes: Lane[], at: string | null): Lane | null {
  const from = lanes.findIndex((l) => l.key === at);
  for (let k = 1; k <= lanes.length; k++) {
    const l = lanes[(from + k + lanes.length) % lanes.length];
    if (l.left && l.key !== at) return l;
  }
  return null;
}
