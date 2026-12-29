/** What you do to the lines of a list, the same in the note, in the shop and
 *  on the board: tick, add, take off, another aisle, finish. */
import { toast } from "@/store/toastStore";

import { AISLE_NAMES, aisleOf, keptByAisle, orderOf, placeByAisle } from "./aisles";
import { grouped } from "./ops";
import { keyOf, notesActions } from "./store";
import type { Note, NoteItem } from "./types";

/** A list to shop with: yours, or one kept by aisle. */
export const forShop = (n: Pick<Note, "kind" | "shopping" | "list_opts">) => n.kind === "list" && (!!n.shopping || keptByAisle(n));

/** A line takes the ones under it with it. */
export function tickItem(note: Note, item: NoteItem, checked: boolean) {
  notesActions.patchItem(note.id, item.id, { checked });
  if (!item.parent_id) for (const k of note.items) if (k.parent_id === item.id && k.checked !== checked) notesActions.patchItem(note.id, k.id, { checked });
}

/** What was typed, as lines: on a list for the shop a comma starts a new one. */
export const linesOf = (text: string, shop: boolean) =>
  text
    .split(shop ? /[\n,;]+/ : /\n+/)
    .map((t) => t.replace(/^\s*(?:[-*•]|\[[ x]?\]|[☐☑])\s+/i, "").trim().slice(0, 1000))
    .filter(Boolean)
    .map((t) => (shop ? t[0].toUpperCase() + t.slice(1) : t));

/** Put these on the list, at its end (or in their aisle). In the shop, what
 *  is on it already is only pointed at, and what lies in the basket comes
 *  back out. Returns the lines' ids. */
export function addLines(note: Note, text: string): string[] {
  const shop = forShop(note);
  const items = [...note.items];
  let last = keptByAisle(note) ? null : (grouped(items).at(-1)?.id ?? null);
  return linesOf(text, shop).map((t) => {
    const same = shop ? items.filter((i) => keyOf(i.text) === keyOf(t)) : [];
    const had = same.find((i) => !i.checked) ?? same[0];
    if (had) {
      if (had.checked) notesActions.patchItem(note.id, had.id, { checked: false });
      return had.id;
    }
    const id = notesActions.addItem(note.id, { text: t }, last);
    items.push({ id, parent_id: null, text: t, checked: false });
    if (last) last = id;
    return id;
  });
}

/** Off the list, with Undo. */
export function takeOff(note: Note, item: Pick<NoteItem, "id" | "text">) {
  const back = notesActions.takeOff(note.id, [item.id]);
  toast.info(item.text.trim() ? `Took off “${item.text.trim().slice(0, 40)}”` : "Took a line off", { action: { label: "Undo", onClick: () => notesActions.putItems(note.id, back) } });
}

/** What is ticked leaves the list, with Undo. */
export function finish(note: Note) {
  const back = notesActions.finishShop(note.id);
  if (!back.length) return;
  toast.info(forShop(note) ? "Shop finished" : "Cleared what was done", { action: { label: "Undo", onClick: () => notesActions.putItems(note.id, back) } });
}

export const aisleFor = (i: Pick<NoteItem, "aisle" | "text">) => i.aisle ?? aisleOf(i.text);

/** The aisles you can put a thing in, in the order of your shop. */
export const aislesOf = (note: Note) => orderOf(note).map((key) => ({ key, name: AISLE_NAMES[key] }));

/** Into another aisle; the list remembers it for next time. */
export function toAisle(note: Note, item: NoteItem, aisle: string) {
  const rest = note.items.filter((i) => i.id !== item.id && i.parent_id !== item.id);
  notesActions.patchItem(note.id, item.id, { aisle, position: placeByAisle(rest, aisle, orderOf(note)) });
}
