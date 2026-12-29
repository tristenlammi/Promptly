/**
 * Changes to notes, as this device makes them. Each one is applied to the
 * note on screen at once and queued in the outbox; the sync loop
 * (``store.ts``) sends them in order. Every op carries the ids it needs
 * (client-made note and item ids), so sending one twice does nothing new,
 * and applying one twice to a note gives the same note — which is what lets
 * a sent change stay on screen until the refreshed note arrives.
 */
import { keptByAisle, orderOf, sortByAisle } from "./aisles";
import type { ItemBack } from "./api";
import { attachmentCounts, bodyLines, displayTitle, docText, tickBlock, type DocNode, type Note, type NoteAttachment, type ListOpts, type NoteItem, type NoteKind, type NoteLabel, type NoteReminder, type ReminderIn } from "./types";

export type ItemFields = { text?: string; checked?: boolean; parent_id?: string | null; position?: number; aisle?: string };
export type MeFields = { pinned?: boolean; archived?: boolean; position?: number; seen?: boolean; board?: boolean; shopping?: boolean; found_off?: string[] };
export type NoteFields = { title?: string; body_doc?: DocNode | null; color?: string; kind?: NoteKind; list_opts?: ListOpts; checkpoint?: "ai" };
export type Base = { title: string; body_doc: DocNode | null; color: string };

export type Op = (
  | { k: "create"; id: string; note: Note }
  | { k: "patch"; id: string; fields: NoteFields; base: Base }
  | { k: "item_add"; id: string; item: NoteItem; after_id: string | null }
  | { k: "item_patch"; id: string; iid: string; fields: ItemFields; by?: string }
  | { k: "item_delete"; id: string; iid: string }
  // Undo of a removal: these items again, as they were.
  | { k: "items_put"; id: string; items: ItemBack[] }
  // ``ids``: only these (what the person saw).
  | { k: "items_bulk"; id: string; action: BulkItemsAction; ids?: string[] }
  | { k: "me"; id: string; fields: MeFields }
  | { k: "labels"; id: string; labels: NoteLabel[] }
  | { k: "trash"; id: string; owner: boolean }
  | { k: "restore"; id: string }
  | { k: "forever"; id: string }
  | { k: "empty_trash"; id: "" }
  // A picture or recording already in Drive (uploaded, or from Photos) goes in the note.
  | { k: "attach"; id: string; att: NoteAttachment }
  | { k: "detach"; id: string; aid: string; kind: "image" | "audio" }
  | { k: "transcribe"; id: string; aid: string }
  // Your reminder (a task in your Tasks); null takes it off.
  | { k: "reminder"; id: string; reminder: ReminderIn | null }
  /** When it was made here: the note is that new until the server says when. */
) & { at?: string };

export type BulkItemsAction = "untick_all" | "delete_ticked" | "sort" | "sort_aisle";

export interface QueuedOp {
  seq: number;
  op: Op;
  /** Sent and accepted; kept on screen until the note is refetched. */
  landed?: number;
}

const now = () => new Date().toISOString();

/** Items in the order a list shows them: each top-level item, then its own. */
export function grouped(items: NoteItem[]): NoteItem[] {
  const byPos = [...items].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const ids = new Set(byPos.map((i) => i.id));
  const tops = byPos.filter((i) => !i.parent_id || !ids.has(i.parent_id));
  const kids = new Map<string, NoteItem[]>();
  for (const i of byPos) if (i.parent_id && ids.has(i.parent_id)) kids.set(i.parent_id, [...(kids.get(i.parent_id) ?? []), i]);
  return tops.flatMap((t) => [t, ...(kids.get(t.id) ?? [])]);
}

/** A text note's words follow its ticks (a card has only its first lines). */
function reread(n: Note): Note {
  if (n.kind !== "text" || n.body_doc === undefined) return n;
  const text = docText(n.body_doc, n.items);
  return { ...n, body_text: text, snippet: n.snippet === null ? null : text.slice(0, 1000) };
}

/** A card only has a preview of its list: the server's counts, moved by what
 *  changed here. */
function withItems(n: Note, items: NoteItem[], delta: { total?: number; checked?: number } = {}): Note {
  return reread({
    ...n,
    items,
    items_total: Math.max(0, n.items_total + (delta.total ?? 0)),
    items_checked: Math.max(0, n.items_checked + (delta.checked ?? 0)),
  });
}

/** Changes that make a note "changed today", as on the server; your pin,
 *  labels and reminder don't. */
const TOUCHES = new Set<Op["k"]>(["patch", "item_add", "item_patch", "item_delete", "items_put", "items_bulk", "attach", "detach"]);

function positionAfter(items: NoteItem[], afterId: string | null): number {
  const sorted = [...items].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  if (!afterId) return (sorted.length ? sorted[sorted.length - 1].position ?? 0 : 0) + 1;
  const i = sorted.findIndex((x) => x.id === afterId);
  if (i < 0) return (sorted.length ? sorted[sorted.length - 1].position ?? 0 : 0) + 1;
  const a = sorted[i].position ?? 0;
  const b = sorted[i + 1]?.position;
  return b === undefined ? a + 1 : (a + b) / 2;
}

/** ``note`` with ``op`` applied (null: the note is gone from this device). */
export function applyOp(note: Note | null, op: Op): Note | null {
  const n = apply(note, op);
  if (!n || !op.at || !TOUCHES.has(op.k) || n === note || n.updated_at >= op.at) return n;
  return { ...n, updated_at: op.at };
}

function apply(note: Note | null, op: Op): Note | null {
  if (op.k === "create") return note ?? op.note;
  if (op.k === "empty_trash") return note && note.trashed_at ? null : note;
  if (!note) return null;
  switch (op.k) {
    case "patch": {
      let n: Note = { ...note };
      const f = op.fields;
      if (f.kind && f.kind !== n.kind) n = convert(n, f.kind);
      if (f.title !== undefined) n.title = f.title;
      if (f.color !== undefined) n.color = f.color;
      if (f.list_opts !== undefined) {
        const turnedOn = !keptByAisle(n) && !!f.list_opts.aisles;
        n.list_opts = { ...f.list_opts };
        // Keeping it sorted by aisle sorts it now (the server does the same).
        if (turnedOn && n.kind === "list") n.items = sortByAisle(n.items, orderOf(n));
      }
      if (f.body_doc !== undefined && n.kind === "text") {
        n.body_doc = f.body_doc;
        n = reread(n);
      }
      return n;
    }
    case "item_add": {
      if (note.items.some((i) => i.id === op.item.id)) return note;
      const item = { ...op.item, position: op.item.position ?? positionAfter(note.items, op.after_id) };
      const n = withItems(note, [...note.items, item], { total: 1, checked: item.checked ? 1 : 0 });
      return note.lines ? { ...n, lines: [...note.lines, { item: item.id }] } : n;
    }
    case "item_patch": {
      const cur = note.items.find((i) => i.id === op.iid);
      if (!cur) {
        // A card's preview may not hold the item: only the counts move.
        if (op.fields.checked === undefined) return note;
        return withItems(note, note.items, { checked: op.fields.checked ? 1 : -1 });
      }
      const next = { ...cur, ...op.fields };
      if (op.fields.checked !== undefined && op.fields.checked !== cur.checked) {
        next.checked_at = op.fields.checked ? op.at ?? now() : null;
        next.checked_by = op.fields.checked ? op.by ?? null : null;
      }
      const d = op.fields.checked === undefined || op.fields.checked === cur.checked ? 0 : op.fields.checked ? 1 : -1;
      return withItems(
        note,
        note.items.map((i) => (i.id === op.iid ? next : i)),
        { checked: d },
      );
    }
    case "item_delete": {
      const cur = note.items.find((i) => i.id === op.iid);
      if (!cur) return note;
      const items = note.items.filter((i) => i.id !== op.iid).map((i) => (i.parent_id === op.iid ? { ...i, parent_id: null } : i));
      return withItems(note, items, { total: -1, checked: cur.checked ? -1 : 0 });
    }
    case "items_put": {
      const have = new Set(note.items.map((i) => i.id));
      const back = op.items.filter((i) => !have.has(i.id));
      const all: NoteItem[] = [...note.items, ...back.map((i) => ({ ...i, from_plan: !!i.ref }))];
      // One that moved up a level when its parent went goes under it again.
      const parent = new Map(op.items.map((i) => [i.id, i.parent_id]));
      const ids = new Set(all.map((i) => i.id));
      const items = all.map((i) => {
        const p = i.parent_id ?? parent.get(i.id) ?? null;
        return p && ids.has(p) ? { ...i, parent_id: p } : { ...i, parent_id: null };
      });
      return withItems(note, items, { total: back.length, checked: back.filter((i) => i.checked).length });
    }
    case "items_bulk": {
      const mine = op.ids ? new Set(op.ids) : null;
      const hit = (i: NoteItem) => i.checked && (!mine || mine.has(i.id));
      if (op.action === "untick_all") {
        const n = note.items.filter(hit).length;
        return reread({
          ...note,
          items: note.items.map((i) => (hit(i) ? { ...i, checked: false, checked_at: null, checked_by: null } : i)),
          items_checked: mine ? Math.max(0, note.items_checked - n) : 0,
        });
      }
      if (op.action === "delete_ticked") {
        const gone = new Set(note.items.filter(hit).map((i) => i.id));
        const items = note.items.filter((i) => !gone.has(i.id)).map((i) => (i.parent_id && gone.has(i.parent_id) ? { ...i, parent_id: null } : i));
        const n = mine ? gone.size : note.items_checked;
        return reread({ ...note, items, items_total: Math.max(0, note.items_total - n), items_checked: Math.max(0, note.items_checked - n) });
      }
      if (op.action === "sort_aisle") return { ...note, items: sortByAisle(note.items, orderOf(note)) };
      const tops = note.items.filter((i) => !i.parent_id).sort((a, b) => a.text.localeCompare(b.text, undefined, { sensitivity: "base" }) || (a.position ?? 0) - (b.position ?? 0));
      const order = tops.flatMap((t) => [t, ...note.items.filter((i) => i.parent_id === t.id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))]);
      const seen = new Set(order.map((i) => i.id));
      const rest = note.items.filter((i) => !seen.has(i.id));
      return { ...note, items: [...order, ...rest].map((i, n) => ({ ...i, position: n + 1 })) };
    }
    case "me": {
      const n = { ...note };
      if (op.fields.archived !== undefined) {
        n.archived = op.fields.archived;
        if (op.fields.archived) n.pinned = n.shopping = false;
      }
      if (op.fields.board !== undefined) {
        const at = op.at ?? now();
        n.board_at = op.fields.board ? at : null;
        n.away_at = op.fields.board ? null : at;
        if (op.fields.board) n.archived = false;
        else n.pinned = false;
      }
      if (op.fields.shopping !== undefined) {
        n.shopping = op.fields.shopping;
        if (op.fields.shopping) {
          n.archived = false;
          n.away_at = null;
        }
      }
      if (op.fields.pinned !== undefined) {
        if (op.fields.pinned && !n.pinned) n.position = topPosition(op.at);
        n.pinned = op.fields.pinned;
        if (op.fields.pinned) {
          n.archived = false;
          n.away_at = null;
        }
      }
      if (op.fields.found_off) n.found_off = op.fields.found_off;
      if (op.fields.position !== undefined) n.position = op.fields.position;
      if (op.fields.seen) {
        n.changed = false;
        n.seen_seq = n.change_seq;
      }
      return n;
    }
    case "labels":
      return { ...note, labels: op.labels };
    case "trash":
      return op.owner ? { ...note, trashed_at: note.trashed_at ?? now(), pinned: note.pinned } : null;
    case "restore":
      return { ...note, trashed_at: null };
    case "forever":
      return null;
    case "attach": {
      const a = note.attachments;
      if (Array.isArray(a)) return a.some((x) => x.id === op.att.id) ? note : { ...note, attachments: [...a, op.att] };
      // A card: only the counts move.
      const c = attachmentCounts(note);
      return {
        ...note,
        attachments: op.att.kind === "image" ? { ...c, images: c.images + 1 } : { ...c, audio: c.audio + 1, audio_ms: c.audio_ms + (op.att.duration_ms ?? 0) },
      };
    }
    case "detach": {
      const a = note.attachments;
      if (Array.isArray(a)) return { ...note, attachments: a.filter((x) => x.id !== op.aid) };
      const c = attachmentCounts(note);
      return {
        ...note,
        covers: note.covers?.filter((x) => x.id !== op.aid),
        attachments: op.kind === "image" ? { ...c, images: Math.max(0, c.images - 1) } : { ...c, audio: Math.max(0, c.audio - 1) },
      };
    }
    case "reminder":
      return { ...note, has_reminder: !!op.reminder, reminder: op.reminder ? reminderPreview(note, op.reminder) : null };
    case "transcribe": {
      const a = note.attachments;
      if (!Array.isArray(a)) return note;
      return { ...note, attachments: a.map((x) => (x.id === op.aid ? { ...x, transcript_state: "pending" as const } : x)) };
    }
  }
}

/** A reminder as it will be, until the server's (with its task) is back. */
export function reminderPreview(note: Note, r: ReminderIn): NoteReminder {
  const prev = note.reminder;
  const at = new Date(`${r.due}T${r.time ?? "09:00"}:00`);
  return {
    ...r,
    at: Number.isNaN(at.getTime()) ? null : at.toISOString(),
    task_file_id: prev?.task_file_id ?? "",
    task_id: prev?.task_id ?? "",
    title: prev?.title ?? displayTitle(note),
    href: prev?.href ?? "",
    local: true,
  };
}

/** The newest one kept at hand comes first. */
export const topPosition = (at?: string) => -(at ? new Date(at).getTime() : Date.now()) / 1000;

/** A list from a text, or a text from a list, as the server does it: every
 *  line becomes an item and what could be ticked keeps its tick; every item
 *  becomes a line to tick, so words can go around it. */
function convert(n: Note, kind: NoteKind): Note {
  if (kind === "list") {
    const rows: (NoteItem | string)[] =
      n.body_doc === undefined
        ? [...(n.snippet ?? "").split("\n").filter((l) => l.trim() && !/^[☐☑] /.test(l)).map((l) => l.trim()), ...grouped(n.items)]
        : bodyLines(n.body_doc, n.items).flatMap((l): (NoteItem | string)[] =>
            l.item ? [l.item] : docText({ type: "doc", content: [l.block] }).split("\n").map((x) => x.trim()).filter(Boolean),
          );
    const items = rows.map((r, i): NoteItem => (typeof r === "string" ? { id: `conv-${n.id}-${i}`, parent_id: null, text: r, checked: false, position: i + 1 } : { ...r, position: i + 1 }));
    const words = rows.filter((r) => typeof r === "string").length;
    return { ...n, kind, lines: null, body_doc: null, body_text: "", snippet: n.snippet === null ? null : "", items, items_total: n.items_total + words };
  }
  const items = grouped(n.items);
  return reread({ ...n, kind, items, body_doc: items.length ? { type: "doc", content: items.map((i) => tickBlock(i.id)) } : null });
}

/** Fold ``next`` into ``prev`` when they're the same kind of change to the
 *  same thing (typing makes many; the server needs the last). */
export function coalesce(prev: Op, next: Op): Op | null {
  if (prev.id !== next.id) return null;
  if (prev.k === "create" && next.k !== "create") {
    // Not sent yet: the new note simply starts with the change in it
    // (what a new note can't carry goes after it).
    if (next.k === "patch" && next.fields.list_opts) return null;
    if (next.k === "me" && Object.keys(next.fields).some((k) => !["pinned", "archived", "position", "seen"].includes(k))) return null;
    const n = applyOp(prev.note, next);
    return n && ["patch", "item_add", "item_patch", "item_delete", "items_put", "items_bulk", "me", "labels"].includes(next.k) ? { ...prev, note: n } : null;
  }
  if (prev.k === "patch" && next.k === "patch") {
    if (next.fields.kind !== undefined && next.fields.kind !== prev.fields.kind) return null;
    return { ...prev, fields: { ...prev.fields, ...next.fields }, at: next.at };
  }
  if (prev.k === "item_patch" && next.k === "item_patch" && prev.iid === next.iid) return { ...prev, fields: { ...prev.fields, ...next.fields }, at: next.at };
  if (prev.k === "item_add" && next.k === "item_patch" && prev.item.id === next.iid) return { ...prev, item: { ...prev.item, ...next.fields }, at: next.at };
  // "Put away" after "Keep at hand" must stay in that order: only a repeat of
  // the same thing, or what has nothing to do with it, folds in.
  if (prev.k === "me" && next.k === "me" && Object.keys(next.fields).every((k) => k in prev.fields || ["seen", "position", "found_off"].includes(k))) return { ...prev, fields: { ...prev.fields, ...next.fields }, at: next.at };
  if (prev.k === "labels" && next.k === "labels") return next;
  if (prev.k === "reminder" && next.k === "reminder") return next;
  return null;
}

export { docText };
