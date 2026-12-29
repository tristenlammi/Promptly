import { describe, expect, it, vi } from "vitest";

vi.mock("./db", () => ({ notesDb: new Proxy({}, { get: () => async () => undefined }) }));

import { boardOrder, drawersOf, leavesAt, monthsOf, onBoard, quietDate } from "./board";
import { findIn } from "./found";
import { mergeDocs } from "./merge";
import { applyOp, coalesce, type Op } from "./ops";
import { bodyLines, docText, tickBlock, type DocNode, type Note, type NoteItem } from "./types";
import { isQuestion, offersFor } from "./when";

const NOW = new Date("2027-01-12T10:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

function note(p: Partial<Note> = {}): Note {
  return {
    id: "n1", kind: "text", title: "", snippet: null, body_doc: null, body_text: "", color: "default", list_opts: {}, items: [], items_total: 0, items_checked: 0,
    pinned: false, archived: false, position: 0, seen_seq: 0, labels: [], owner_id: "u", is_owner: true, member_ids: [], shared: false, attachments: [], has_reminder: false,
    changed: false, revision: 1, change_seq: 1, source: "web", created_at: daysAgo(1), updated_at: daysAgo(1), edited_by: "u", trashed_at: null, doc_file_id: null, ...p,
  };
}
const item = (id: string, text: string, p: Partial<NoteItem> = {}): NoteItem => ({ id, parent_id: null, text, checked: false, position: 1, ...p });
const para = (id: string, text: string): DocNode => ({ type: "paragraph", attrs: { id }, content: [{ type: "text", text }] });
const doc = (...content: DocNode[]): DocNode => ({ type: "doc", content });
const text = (...lines: string[]) => note({ body_doc: doc(...lines.map((l, i) => para(`p${i}`, l))) });

describe("ticks inside a text", () => {
  const n = note({ body_doc: doc(para("a", "For Friday"), tickBlock("i1"), para("b", "and then"), tickBlock("i2")), items: [item("i2", "Cups", { checked: true, position: 2 }), item("i1", "Cake"), item("i3", "Lost", { position: 3 })] });

  it("reads them where they stand, and one without a place last", () => {
    expect(docText(n.body_doc, n.items)).toBe("For Friday\n☐ Cake\nand then\n☑ Cups\n☐ Lost");
    expect(bodyLines(doc(tickBlock("gone")), [])).toEqual([]);
  });

  it("ticking changes the words of the note, not its body", () => {
    const after = applyOp(n, { k: "item_patch", id: "n1", iid: "i1", fields: { checked: true }, by: "u", at: NOW.toISOString() })!;
    expect(after.body_doc).toBe(n.body_doc);
    expect(after.body_text).toContain("☑ Cake");
    expect(after.items.find((i) => i.id === "i1")!.checked_by).toBe("u");
    expect(after.updated_at).toBe(NOW.toISOString());
  });

  it("text to list and back keeps every line and every tick", () => {
    const list = applyOp(n, { k: "patch", id: "n1", fields: { kind: "list" }, base: { title: "", body_doc: null, color: "default" } })!;
    expect(list.items.map((i) => [i.text, i.checked])).toEqual([["For Friday", false], ["Cake", false], ["and then", false], ["Cups", true], ["Lost", false]]);
    const back = applyOp(list, { k: "patch", id: "n1", fields: { kind: "text" }, base: { title: "", body_doc: null, color: "default" } })!;
    expect(back.items).toHaveLength(5);
    expect(back.body_text).toContain("☑ Cups");
  });

  it("two people's edits: a line to tick someone added stays, one someone took off goes", () => {
    const base = doc(para("a", "One"), tickBlock("i1"), tickBlock("i2"));
    const theirs = doc(para("a", "One"), tickBlock("i1"), tickBlock("i2"), tickBlock("i9"));
    const mine = doc(para("a", "One, changed"), tickBlock("i1"));
    expect(mergeDocs(base, theirs, mine, "Sam")!.content!.map((b) => b.attrs!.id)).toEqual(["a", "i1", "i9"]);
  });
});

describe("undo of a removal", () => {
  it("puts things back where they were, under what they were under", () => {
    const n = note({ kind: "list", items: [item("a", "Fruit"), item("b", "Limes", { parent_id: "a", position: 2, checked: true })], items_total: 2, items_checked: 1 });
    const gone = applyOp(n, { k: "item_delete", id: "n1", iid: "a" })!;
    expect(gone.items).toEqual([expect.objectContaining({ id: "b", parent_id: null })]);
    const back = applyOp(gone, { k: "items_put", id: "n1", items: [{ id: "a", text: "Fruit", parent_id: null, checked: false, position: 1 }, { id: "b", text: "Limes", parent_id: "a", checked: true, position: 2 }] })!;
    expect(back.items.find((i) => i.id === "b")!.parent_id).toBe("a");
    expect([back.items_total, back.items_checked]).toEqual([2, 1]);
  });

  it("finishing the shop takes only what was in the basket then", () => {
    const n = note({ kind: "list", items: [item("a", "Milk", { checked: true }), item("b", "Tea", { checked: true })], items_total: 2, items_checked: 2 });
    const after = applyOp(n, { k: "items_bulk", id: "n1", action: "delete_ticked", ids: ["a"] })!;
    expect(after.items.map((i) => i.id)).toEqual(["b"]);
    expect([after.items_total, after.items_checked]).toEqual([1, 1]);
  });
});

describe("the queue", () => {
  const me = (fields: Extract<Op, { k: "me" }>["fields"]): Op => ({ k: "me", id: "n1", fields });
  it("keeps 'Put away' after 'Keep at hand'", () => {
    expect(coalesce(me({ pinned: true }), me({ board: false }))).toBeNull();
    expect(coalesce(me({ pinned: true }), me({ pinned: false }))).toMatchObject({ fields: { pinned: false } });
  });
  it("a new note doesn't swallow what it can't carry", () => {
    expect(coalesce({ k: "create", id: "n1", note: note() }, me({ shopping: true }))).toBeNull();
  });
});

describe("the board", () => {
  const now = NOW.getTime();
  it("two weeks untouched, and a note is put away by itself", () => {
    expect(onBoard(note({ updated_at: daysAgo(13) }), now)).toBe(true);
    expect(onBoard(note({ updated_at: daysAgo(15) }), now)).toBe(false);
    expect(onBoard(note({ updated_at: daysAgo(90), pinned: true }), now)).toBe(true);
    expect(onBoard(note({ updated_at: daysAgo(90), board_at: daysAgo(2) }), now)).toBe(true);
    expect(onBoard(note({ updated_at: daysAgo(3), away_at: daysAgo(1) }), now)).toBe(false);
    expect(onBoard(note({ updated_at: daysAgo(1), away_at: daysAgo(3) }), now)).toBe(true);
  });
  it("a reminder brings it back the day before", () => {
    const at = (h: number) => ({ due: "", time: null, repeat: null, at: new Date(now + h * 3_600_000).toISOString(), task_file_id: "", task_id: "", title: "", href: "" });
    expect(onBoard(note({ updated_at: daysAgo(40), reminder: at(20) }), now)).toBe(true);
    expect(onBoard(note({ updated_at: daysAgo(40), reminder: at(60) }), now)).toBe(false);
  });
  it("the shopping list first, then what is kept at hand, then the newest", () => {
    const ids = [note({ id: "old", updated_at: daysAgo(5) }), note({ id: "p2", pinned: true, position: 2 }), note({ id: "new", updated_at: daysAgo(1) }), note({ id: "shop", shopping: true, updated_at: daysAgo(9) }), note({ id: "p1", pinned: true, position: 1 })].sort(boardOrder).map((n) => n.id);
    expect(ids).toEqual(["shop", "p1", "p2", "new", "old"]);
    expect(leavesAt(note({ pinned: true }))).toBeNull();
  });
  it("drawers by label, and one for the rest", () => {
    const l = (name: string) => ({ id: name, name, color: null });
    const d = drawersOf([note({ id: "a", updated_at: daysAgo(40), labels: [l("Trips")] }), note({ id: "b", updated_at: daysAgo(50) }), note({ id: "c", updated_at: daysAgo(1), labels: [l("Home")] })], now);
    expect(d.map((x) => [x.name, x.notes.length])).toEqual([["Home", 0], ["Trips", 1], ["Everything else", 1]]);
  });
  it("quiet dates and months", () => {
    expect(quietDate(NOW, NOW)).toBe("Today");
    expect(quietDate(daysAgo(1), NOW)).toBe("Yesterday");
    expect(monthsOf([note({ updated_at: daysAgo(1) }), note({ id: "x", updated_at: daysAgo(60) })], NOW).map((m) => m.notes.length)).toEqual([1, 1]);
  });
});

describe("what a note says", () => {
  const kinds = (n: Note) => findIn(n, NOW).map((f) => f.kind);
  it("a day with its time", () => {
    const n = { ...text("Dentist for Mia, 21 January at 3pm", "12 Smith St, Baringa"), updated_at: NOW.toISOString() };
    expect(findIn(n, NOW)[0]).toMatchObject({ kind: "event", title: "Dentist for Mia", date: "2027-01-21", start: "15:00" });
    expect(kinds(n)).toContain("place");
  });
  it("a day that has been isn't offered, and a no is remembered", () => {
    expect(kinds(text("Party on 3 March 2025"))).toEqual([]);
    const n = { ...text("Party on 3 March 7-9pm"), updated_at: NOW.toISOString() };
    const f = findIn(n, NOW);
    expect(f[0]).toMatchObject({ start: "19:00", end: "21:00" });
    expect(findIn({ ...n, found_off: [f[0].key] }, NOW)).toEqual([]);
  });
  it("a phone number and whose it is, but not a password or a price", () => {
    expect(findIn(text("Plumber Dave: 0400 000 111"), NOW)).toEqual([expect.objectContaining({ kind: "contact", name: "Plumber Dave", phone: "0400 000 111" })]);
    expect(kinds(text("Wi-Fi password 04000001112", "It cost 1200.50", "Gate code 4471", "2019-2024"))).toEqual([]);
  });
  it("a recipe, and nothing else from it", () => {
    expect(kinds(text("Ingredients", "200 g flour", "2 cups milk", "1 tsp salt", "Method", "Bake at 200 for Sunday lunch"))).toEqual(["recipe"]);
  });
  it("things to do", () => {
    expect(kinds(text("Call the bank", "Book the ferry", "nice weather"))).toEqual(["tasks"]);
  });
  it("ordinary writing gives nothing", () => {
    expect(kinds(text("May the best one win", "Sun cream and a hat", "We sat in March sun", "Second place: 12 points"))).toEqual([]);
  });
});

describe("one line to write anything", () => {
  const now = NOW;
  it("things to buy", () => {
    expect(offersFor("oat milk and limes", now)).toEqual([{ kind: "shopping", items: ["Oat milk", "Limes"] }]);
    expect(offersFor("buy eggs", now)[0]).toMatchObject({ kind: "shopping", items: ["Eggs"] });
    expect(offersFor("light bulbs on the shopping list", now)[0]).toMatchObject({ items: ["Light bulbs"] });
  });
  it("something with a time", () => {
    expect(offersFor("call the vet Thursday 3pm", now)).toEqual([{ kind: "reminder", title: "Call the vet", reminder: { due: "2027-01-14", time: "15:00", repeat: null } }]);
  });
  it("a list", () => {
    expect(offersFor("Packing: passport, charger, socks", now)).toEqual([{ kind: "list", title: "Packing", items: ["Passport", "Charger", "Socks"] }]);
    expect(offersFor("Camping 2027: tent, chairs", now)).toEqual([{ kind: "list", title: "Camping 2027", items: ["Tent", "Chairs"] }]);
    expect(offersFor("swimming Thursday 4:30, bring towels", now)[0]).toMatchObject({ kind: "reminder" });
  });
  it("just a note", () => {
    expect(offersFor("The gate code is 4471", now)).toEqual([]);
    expect(offersFor("Ideas for the garden", now)).toEqual([]);
  });
  it("a question", () => {
    expect(isQuestion("what is the gate code")).toBe(true);
    expect(isQuestion("gate code")).toBe(false);
  });
});
