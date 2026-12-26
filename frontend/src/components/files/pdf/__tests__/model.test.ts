import { describe, expect, it } from "vitest";

import { findIn } from "../find";
import { apply, frameOf, joinRects, mul, smooth, thin, viewOf, type Box } from "../geometry";
import {
  addMark, changeMark, changeWords, describePages, filesOf, historyReducer, isRedrawn, movePages, newPage, previewPlan, removeMark, removePages,
  splitAt, startHistory, startState, toPlan, turnPages, type Mark,
} from "../model";

const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 5));

describe("places on a page", () => {
  const box: Box = [10, 20, 210, 320];
  it("shows the page's corner where it belongs, however it is turned", () => {
    // Upper left of the page as it was made, at (10, 320).
    near(apply(viewOf(box, 0).m, 10, 320), [0, 0]);
    near(apply(viewOf(box, 90).m, 10, 320), [300, 0]);
    near(apply(viewOf(box, 180).m, 10, 320), [200, 300]);
    near(apply(viewOf(box, 270).m, 10, 320), [0, 200]);
    expect([viewOf(box, 90).w, viewOf(box, 90).h]).toEqual([300, 200]);
  });
  it("finds its way back", () => {
    for (const t of [0, 90, 180, 270]) {
      const v = viewOf(box, t);
      near(apply(v.back, ...apply(v.m, 77, 111)), [77, 111]);
    }
  });
  it("draws a mark upright on the page as it was turned", () => {
    for (const t of [0, 90, 180, 270]) {
      const f = frameOf([50, 60, 150, 100], t);
      const m = mul(f.m, viewOf(box, t).m);
      // Right stays right and down stays down.
      near(m.slice(0, 4), [1, 0, 0, 1]);
      expect(f.w * f.h).toBe(4000);
    }
  });
  it("joins the pieces of a line, not two columns", () => {
    expect(joinRects([[0, 0, 40, 10], [41, 1, 90, 11], [0, 14, 30, 24], [200, 0, 240, 10]])).toEqual([[0, 0, 90, 11], [200, 0, 240, 10], [0, 14, 30, 24]]);
  });
  it("keeps corners and drops points on the way", () => {
    expect(thin([0, 0, 5, 0.01, 10, 0, 10, 10], 0.5)).toEqual([0, 0, 10, 0, 10, 10]);
    expect(smooth([0, 0, 10, 0, 10, 10])).toBe("M0 0Q10 0 10 5L10 10");
  });
});

describe("steps", () => {
  const mark: Mark = { id: "a", type: "rect", box: [0, 0, 10, 10] };
  it("goes back and forth", () => {
    let h = startHistory(startState(2));
    const key = h.now.pages[0].key;
    h = historyReducer(h, { type: "do", change: addMark(key, mark) });
    h = historyReducer(h, { type: "do", change: turnPages([key], 90) });
    expect(h.now.pages[0]).toMatchObject({ turn: 90, marks: [{ id: "a" }] });
    h = historyReducer(h, { type: "undo" });
    expect(h.now.pages[0]).toMatchObject({ turn: 0, marks: [{ id: "a" }] });
    h = historyReducer(historyReducer(h, { type: "undo" }), { type: "undo" });
    expect(h.now.pages[0].marks).toEqual([]);
    h = historyReducer(historyReducer(h, { type: "redo" }), { type: "redo" });
    expect(h.now.pages[0].turn).toBe(90);
    // Something new takes the place of what was undone.
    h = historyReducer(h, { type: "undo" });
    h = historyReducer(h, { type: "do", change: removeMark(key, mark) });
    expect(h.future).toEqual([]);
  });
  it("counts typing as one step", () => {
    let h = startHistory(startState(1));
    const key = h.now.pages[0].key;
    for (const text of ["a", "ab", "abc"]) h = historyReducer(h, { type: "do", change: changeWords(key, 3, { text }), tag: "w3" });
    expect(h.past).toHaveLength(1);
    h = historyReducer(h, { type: "settle" });
    h = historyReducer(h, { type: "do", change: changeWords(key, 3, { text: "abcd" }), tag: "w3" });
    expect(h.past).toHaveLength(2);
  });
  it("leaves the history alone when nothing changed", () => {
    const h = startHistory(startState(1));
    expect(historyReducer(h, { type: "do", change: removePages([h.now.pages[0].key]) })).toBe(h);
    expect(historyReducer(h, { type: "do", change: changeMark("nope", mark, { width: 3 }) })).toBe(h);
  });
  it("takes a mark over from the PDF once it is changed", () => {
    const s = startState(1);
    const key = s.pages[0].key;
    const old: Mark = { id: "old", type: "rect", box: [0, 0, 1, 1], annot: 4 };
    const moved = changeMark(key, old, { box: [5, 5, 6, 6] }, "new")(s).pages[0];
    expect(moved.drop).toEqual([4]);
    expect(moved.marks).toEqual([{ id: "new", type: "rect", box: [5, 5, 6, 6] }]);
    expect(isRedrawn(moved)).toBe(true);
    expect(removeMark(key, old)(s).pages[0]).toMatchObject({ drop: [4], marks: [] });
  });
  it("moves several pages together", () => {
    const s = startState(5);
    const k = s.pages.map((p) => p.key);
    const order = (n: typeof s) => n.pages.map((p) => p.index);
    expect(order(movePages([k[0], k[3]], 5)(s))).toEqual([1, 2, 4, 0, 3]);
    expect(order(movePages([k[4]], 0)(s))).toEqual([4, 0, 1, 2, 3]);
    expect(movePages([k[1]], 1)(s)).toBe(s);
    expect(movePages([k[1]], 2)(s)).toBe(s);
  });
});

describe("the plan", () => {
  it("says only what was done, black-outs and fields apart", () => {
    const p = newPage("base", 2, {
      marks: [
        { id: "a", type: "signature", box: [0, 0, 9, 9], file: "s1", picture: "data:x" },
        { id: "b", type: "redact", box: [1, 2, 3, 4] },
        { id: "c", type: "field", kind: "text", box: [5, 6, 7, 8], name: "Name", multiline: true },
      ],
      words: { 3: { text: "x" } },
    });
    expect(toPlan([p, newPage("blank", 0, { size: [100, 200], turn: 90 })], { shrink: "light" })).toEqual({
      pages: [
        {
          from: "base", index: 2, words: [{ n: 3, text: "x" }], marks: [{ id: "a", type: "signature", box: [0, 0, 9, 9], file: "s1" }],
          redact: [[1, 2, 3, 4]], fields: [{ kind: "text", box: [5, 6, 7, 8], name: "Name", lines: true, options: undefined, turn: undefined }],
        },
        { from: "blank", index: 0, turn: 90, size: [100, 200], redact: [], fields: [] },
      ],
      shrink: "light",
    });
    expect([...filesOf([p])]).toEqual(["s1"]);
    expect(previewPlan({ ...p, drop: [5, 1] })).toEqual({ index: 2, words: [{ n: 3, text: "x" }], pictures: [], drop: [1, 5] });
  });
  it("names and splits pages", () => {
    expect(describePages([1, 2, 3, 6])).toBe("pages 2–4, 7");
    expect(describePages([2])).toBe("page 3");
    expect(splitAt(5, { every: 2 })).toEqual([[0, 1], [2, 3], [4]]);
    expect(splitAt(5, { starts: "3, 5 and 99, 1" })).toEqual([[0, 1], [2, 3], [4]]);
    expect(splitAt(3, { every: 0 })).toEqual([[0], [1], [2]]);
  });
});

describe("finding", () => {
  it("ignores case and accents and goes over pieces and lines", () => {
    const text = { items: ["The Café is", " ", "open", "until ", "ten"] };
    expect(findIn("p", text, "cafe")).toEqual([{ page: "p", from: [0, 4], to: [0, 8] }]);
    expect(findIn("p", text, "IS OPEN")).toEqual([{ page: "p", from: [0, 9], to: [2, 4] }]);
    expect(findIn("p", text, "open until")).toHaveLength(1);
    expect(findIn("p", text, "  ")).toEqual([]);
  });
});
