/** What a card shows of its note, the same for a card from the server (its
 *  first lines) and a note this device has whole. */
import { grouped } from "./ops";
import { attachmentCounts, bodyLines, docText, type Note, type NoteItem } from "./types";

export type CardRow = { item: NoteItem; text?: undefined } | { text: string; item?: undefined };

/** A text note with ticks among its words: its first lines as they stand. */
export function rowsOf(n: Note, max = 12): CardRow[] {
  const out: CardRow[] = [];
  const say = (text: string) => {
    if (!text.trim()) return;
    const last = out[out.length - 1];
    if (last && last.text !== undefined) last.text += `\n${text}`;
    else out.push({ text });
  };
  if (n.body_doc !== undefined) {
    for (const l of bodyLines(n.body_doc, n.items)) {
      if (l.item) out.push({ item: l.item });
      else say(docText({ type: "doc", content: [l.block] }));
      if (out.length >= max) break;
    }
  } else {
    const by = new Map(n.items.map((i) => [i.id, i]));
    for (const l of n.lines ?? []) {
      if ("item" in l) {
        const item = by.get(l.item);
        if (item) out.push({ item });
      } else say(l.text);
    }
  }
  return out;
}

/** What a list still has to do, each line under its own. */
export const openItems = (n: Note) => grouped(n.items).filter((i) => !i.checked && i.text.trim());

export const cardText = (n: Note) => (n.kind === "text" ? (n.body_text ?? n.snippet ?? "").trim() : "");

/** A code to read across the room: "4471", "B2 09-17". */
export const isCode = (n: Note, text = cardText(n)) => !!n.title.trim() && text.length >= 3 && text.length <= 11 && /\d/.test(text) && /^[A-Z\d][A-Z\d #*./-]*$/.test(text);

/** About how high a card gets, to lay the columns out before it is drawn. */
export function guess(n: Note, width: number, rows: number): number {
  const w = Math.max(100, width - 30);
  const lines = (text: string, px: number) => text.split("\n").reduce((s, l) => s + Math.max(1, Math.ceil((l.length * px) / w)), 0);
  const c = attachmentCounts(n);
  const title = n.title.trim();
  const text = cardText(n);
  let h = 28 + 30;
  if (c.images) h += 128;
  if (title) h += lines(title, 8.4) * 22;
  if (n.kind === "list") h += Math.min(rows, Math.max(1, n.items_total - n.items_checked)) * 44 + (n.shopping ? 70 : 0);
  else if (n.items.length) h += Math.min(6, n.items.length) * 44 + 22;
  else if (isCode(n, text)) h += 50;
  else if (text) h += title ? Math.min(5, lines(text, 7.4)) * 22 : Math.min(6, lines(text, 10.5)) * 28;
  if (c.audio) h += 56;
  return h;
}
