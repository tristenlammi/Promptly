/**
 * A text with things to tick in it, as the editor sees it and as it is kept.
 *
 * Kept: the body has a ``tick`` block that only names an item; the words and
 * the tick are the item's own row, so two people ticking at once never touch
 * the same thing. In the editor the two are one: a ``tick`` block with its
 * words inside. ``compose`` puts them together, ``takeApart`` splits them
 * again, and ``changes`` says what to send.
 */
import { bodyLines, tickBlock, tickId, uuid, type DocNode, type NoteItem } from "./types";

type Row = Pick<NoteItem, "id" | "text" | "checked">;

const words = (n: DocNode): string => (n.type === "text" ? n.text ?? "" : (n.content ?? []).map(words).join(""));

const tick = (i: Row): DocNode => ({ type: "tick", attrs: { id: i.id, checked: i.checked }, ...(i.text ? { content: [{ type: "text", text: i.text }] } : {}) });

export function compose(doc: DocNode | null | undefined, items: NoteItem[]): DocNode | null {
  if (!items.length && !(doc?.content ?? []).some((b) => b.type === "tick")) return doc ?? null;
  const content = bodyLines(doc, items).map((l) => (l.item ? tick(l.item) : l.block));
  return content.length ? { type: "doc", content } : null;
}

export function takeApart(whole: DocNode | null): { doc: DocNode | null; items: Row[] } {
  const items: Row[] = [];
  const content = (whole?.content ?? []).map((b) => {
    if (b.type !== "tick") return b;
    const id = tickId(b) ?? uuid();
    items.push({ id, text: words(b).slice(0, 1000), checked: !!b.attrs?.checked });
    return tickBlock(id);
  });
  return { doc: content.length ? { type: "doc", content } : null, items };
}

export interface MixedChanges {
  /** The body's own words or their order changed. */
  body: { doc: DocNode | null; base: DocNode | null } | null;
  /** ``after``: the line to tick above it. */
  add: (Row & { after: string | null })[];
  edit: { id: string; fields: { text?: string; checked?: boolean } }[];
  gone: string[];
}

/** What typing made different, line by line. */
export function changes(base: DocNode | null, mine: DocNode | null): MixedChanges {
  const was = takeApart(base);
  const now = takeApart(mine);
  const before = new Map(was.items.map((i) => [i.id, i]));
  const out: MixedChanges = { body: null, add: [], edit: [], gone: [] };
  let after: string | null = null;
  for (const i of now.items) {
    const b = before.get(i.id);
    if (!b) out.add.push({ ...i, after });
    else if (b.text !== i.text || b.checked !== i.checked) out.edit.push({ id: i.id, fields: { ...(b.text !== i.text ? { text: i.text } : {}), ...(b.checked !== i.checked ? { checked: i.checked } : {}) } });
    before.delete(i.id);
    after = i.id;
  }
  out.gone = [...before.keys()];
  if (JSON.stringify(now.doc) !== JSON.stringify(was.doc)) out.body = { doc: now.doc, base: was.doc };
  return out;
}
