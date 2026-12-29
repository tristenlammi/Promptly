import { describe, expect, it, vi } from "vitest";

vi.mock("./db", () => ({ notesDb: new Proxy({}, { get: () => async () => undefined }) }));

import { aisleOf } from "./aisles";
import { isCode, rowsOf } from "./card";
import { findIn, fromLook, taskLines } from "./found";
import { linesOf } from "./lists";
import { mergeDocs } from "./merge";
import { changes, compose, takeApart } from "./mixed";
import { around, byMatch, finds, marked, wordsOf } from "./search";
import { lanesOf, nextLane } from "./shopping";
import { tickBlock, type DocNode, type Note, type NoteItem } from "./types";

const note = (p: Partial<Note> = {}): Note => ({
  id: "n1", kind: "text", title: "", snippet: null, body_doc: null, body_text: "", color: "default", list_opts: {}, items: [], items_total: 0, items_checked: 0,
  pinned: false, archived: false, position: 0, seen_seq: 0, labels: [], owner_id: "u", is_owner: true, member_ids: [], shared: false, attachments: [], has_reminder: false,
  changed: false, revision: 1, change_seq: 1, source: "web", created_at: "2027-01-01T10:00:00Z", updated_at: "2027-01-01T10:00:00Z", edited_by: "u", trashed_at: null, doc_file_id: null, ...p,
});
const item = (id: string, text: string, p: Partial<NoteItem> = {}): NoteItem => ({ id, parent_id: null, text, checked: false, position: 1, ...p });
const para = (id: string, text: string): DocNode => ({ type: "paragraph", attrs: { id }, content: [{ type: "text", text }] });
const doc = (...content: DocNode[]): DocNode => ({ type: "doc", content });
const tick = (id: string, text: string, checked = false): DocNode => ({ type: "tick", attrs: { id, checked }, content: [{ type: "text", text }] });

describe("a text with ticks, in the editor", () => {
  const kept = doc(para("a", "For Friday"), tickBlock("i1"), para("b", "and"), tickBlock("i2"));
  const items = [item("i1", "Cake"), item("i2", "Cups", { checked: true, position: 2 })];
  const whole = compose(kept, items);

  it("puts the words in and takes them out again, without loss", () => {
    expect(whole).toEqual(doc(para("a", "For Friday"), tick("i1", "Cake"), para("b", "and"), tick("i2", "Cups", true)));
    expect(takeApart(whole)).toEqual({ doc: kept, items: [{ id: "i1", text: "Cake", checked: false }, { id: "i2", text: "Cups", checked: true }] });
  });

  it("a note without ticks is left as it is", () => {
    const plain = doc(para("a", "Words"));
    expect(compose(plain, [])).toBe(plain);
    expect(compose(null, [])).toBeNull();
  });

  it("ticking sends the tick and nothing else", () => {
    const mine = doc(para("a", "For Friday"), tick("i1", "Cake", true), para("b", "and"), tick("i2", "Cups", true));
    expect(changes(whole, mine)).toEqual({ body: null, add: [], edit: [{ id: "i1", fields: { checked: true } }], gone: [] });
  });

  it("a new line, a changed one and one taken off", () => {
    const mine = doc(para("a", "For Friday"), tick("i1", "Big cake"), tick("i9", "Candles"), para("b", "and"));
    const c = changes(whole, mine);
    expect(c.add).toEqual([{ id: "i9", text: "Candles", checked: false, after: "i1" }]);
    expect(c.edit).toEqual([{ id: "i1", fields: { text: "Big cake" } }]);
    expect(c.gone).toEqual(["i2"]);
    expect(c.body).toEqual({ doc: doc(para("a", "For Friday"), tickBlock("i1"), tickBlock("i9"), para("b", "and")), base: kept });
  });

  it("one ticks while the other rewords the same line: both stay, once", () => {
    const base = doc(tick("i1", "Cake"));
    expect(mergeDocs(base, doc(tick("i1", "Cake", true)), doc(tick("i1", "Big cake")), "Sam")).toEqual(doc(tick("i1", "Big cake", true)));
    expect(mergeDocs(base, doc(tick("i1", "Small cake")), doc(tick("i1", "Cake", true)), "Sam")).toEqual(doc(tick("i1", "Small cake", true)));
  });

  it("my typing elsewhere keeps their tick", () => {
    const base = doc(para("a", "One"), tick("i1", "Cake"));
    expect(mergeDocs(base, doc(para("a", "One"), tick("i1", "Cake", true)), doc(para("a", "One more"), tick("i1", "Cake")), "Sam")).toEqual(doc(para("a", "One more"), tick("i1", "Cake", true)));
  });
});

describe("in the shop", () => {
  const n = note({
    kind: "list",
    items: [item("m", "Milk", { aisle: "dairy" }), item("b", "Bananas", { aisle: "produce", position: 2 }), item("y", "Yoghurt", { aisle: "dairy", position: 3 }), item("old", "Rice", { aisle: "pantry", checked: true, position: 4 })],
  });
  const seen = new Set(["m", "b", "y"]);

  it("goes aisle by aisle, without what was in the basket before", () => {
    const lanes = lanesOf(n, seen);
    expect(lanes.map((l) => l.key).sort()).toEqual(["dairy", "produce"]);
    expect(lanes.find((l) => l.key === "dairy")).toMatchObject({ left: 2 });
  });

  it("keeps what you ticked here in its aisle, and goes round to what is left", () => {
    const after = { ...n, items: n.items.map((i) => (i.id === "b" ? { ...i, checked: true } : i)) };
    const lanes = lanesOf(after, seen);
    expect(lanes.find((l) => l.key === "produce")).toMatchObject({ left: 0 });
    expect(nextLane(lanes, "produce")?.key).toBe("dairy");
    expect(nextLane(lanes, "dairy")).toBeNull();
  });
});

describe("aisles", () => {
  it("knows food, and what isn't", () => {
    const of = (t: string) => aisleOf(t);
    expect(["Milk", "Dishwasher tablets", "AA batteries", "Glad wrap", "Cat food", "Frozen veg", "Fruit juice", "Fruit", "Baked beans", "Gizmo"].map(of)).toEqual([
      "dairy", "household", "household", "household", "household", "frozen", "drinks", "produce", "canned", "other",
    ]);
  });
});

describe("adding lines", () => {
  it("a comma starts a new thing in the shop, not in a list of other things", () => {
    expect(linesOf("milk, eggs", true)).toEqual(["Milk", "Eggs"]);
    expect(linesOf("Call Sam, about the car", false)).toEqual(["Call Sam, about the car"]);
    expect(linesOf("- one\n* two\n[ ] three\n\n☑ four", false)).toEqual(["one", "two", "three", "four"]);
  });
});

describe("searching", () => {
  const vet = note({ title: "Vet", body_text: "Biscuit is due in March", updated_at: "2027-01-02T10:00:00Z" });
  it("a question looks for its own words, a search for all of them", () => {
    expect(wordsOf("When is Biscuit due?")).toEqual(["biscuit", "due"]);
    expect(wordsOf("is it")).toEqual(["is", "it"]);
    expect(finds(vet, ["biscuit", "due"])).toBe(true);
    expect(finds(vet, ["biscuit", "april"])).toBe(false);
  });
  it("marks the words, whatever is typed", () => {
    expect(marked("Biscuit is due", ["due", "biscuit"])).toEqual(["", "Biscuit", " is ", "due", ""]);
    expect(marked("a (b", ["(b"])).toEqual(["a ", "(b", ""]);
  });
  it("the title first, and a long text from where the word is", () => {
    const other = note({ title: "Other", body_text: "vet", updated_at: "2027-01-09T10:00:00Z" });
    expect([other, vet].sort(byMatch(["vet"]))[0]).toBe(vet);
    expect(around(`${"word ".repeat(80)}\nthe code is 12`, ["code"])).toBe("…the code is 12");
  });
});

describe("cards", () => {
  it("a short code is shown big, words are not", () => {
    expect(isCode(note({ title: "Gate", body_text: "4471" }))).toBe(true);
    expect(isCode(note({ title: "Gate", body_text: "ask Sam" }))).toBe(false);
  });
  it("words and ticks as they stand, words beside each other together", () => {
    const n = note({ body_doc: doc(para("a", "One"), para("b", "Two"), tickBlock("i1")), items: [item("i1", "Cake")] });
    expect(rowsOf(n)).toEqual([{ text: "One\nTwo" }, { item: n.items[0] }]);
  });
});

describe("what is in a note", () => {
  const now = new Date(2027, 0, 12, 10);
  const recital = note({ title: "School recital", updated_at: now.toISOString(), body_doc: doc(para("a", "Mia is on second. Doors open Thursday 21 January at 6pm, 12 Smith Street, Baringa. Bring the blue folder.")) });
  it("the place of something on a day goes with it, also once it is in the calendar", () => {
    const [event, ...rest] = findIn(recital, now);
    expect(event).toMatchObject({ kind: "event", title: "School recital", place: "12 Smith Street, Baringa" });
    expect(rest).toEqual([]);
    expect(findIn({ ...recital, found_off: [event.key] }, now)).toEqual([]);
  });
  it("a name without the words after it", () => {
    expect(findIn(note({ title: "Plumber", body_doc: doc(para("a", "Dave 0400 000 111, comes on Tuesdays")) }), now)[0]).toMatchObject({ kind: "contact", name: "Dave" });
  });
});

describe("things to do in a note", () => {
  it("takes the day out of the words", () => {
    const n = note({ body_doc: doc(para("a", "Call the vet tomorrow"), para("b", "Buy paint")) });
    const [vet, paint] = taskLines(n, new Date(2027, 0, 12, 10));
    expect(vet).toMatchObject({ title: "Call the vet", due: "2027-01-13" });
    expect(paint).toMatchObject({ title: "Buy paint", due: null });
  });
  it("what a model saw that is over isn't offered", () => {
    const out = fromLook({ dates: [{ title: "Old", date: "2020-01-01", start: null, end: null, place: "" }], people: [], places: [], recipe: false, tasks: [] }, new Date(2027, 0, 12));
    expect(out).toEqual([]);
  });
});
