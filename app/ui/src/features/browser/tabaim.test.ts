import { afterEach, expect, test } from "vitest";
import { aimPins, aimTabs, type InHand, type Place } from "./tabaim";

afterEach(() => (document.body.innerHTML = ""));

const at = (e: Element, top: number, height: number, left = 0, width = 200) => (e.getBoundingClientRect = () => new DOMRect(left, top, width, height));

/** A list as `Lane` draws it: tabs 34 high, a group's name 30 with 6 above it. */
function list(all: (number | { g: number; open: boolean; tabs: number[] } | { s: number[] })[], gone?: string) {
  let y = 0;
  const lane = document.createElement("div");
  lane.dataset.lane = "";
  const add = (to: HTMLElement, key: string, first: number, height: number, joins = true) => {
    const ln = to.appendChild(document.createElement("div"));
    const e = ln.appendChild(document.createElement("div"));
    Object.assign(e.dataset, { line: key, first: String(first) });
    if (joins) e.dataset.joins = "";
    if (key.startsWith("t")) e.dataset.tab = String(first);
    at(e, y, key === gone ? 0 : height);
    return e;
  };
  for (const x of all) {
    if (typeof x === "number") {
      add(lane, `t${x}`, x, 34);
      if (`t${x}` !== gone) y += 34;
    } else if ("s" in x) {
      const e = add(lane, `s${x.s[0]}`, x.s[0]!, 42);
      for (const id of x.s) e.appendChild(document.createElement("div")).dataset.tab = String(id);
      y += 42;
    } else {
      const e = add(lane, `g${x.g}`, x.tabs[0]!, 36 + (x.open ? 34 * x.tabs.length : 0), false);
      at(e.appendChild(document.createElement("button")), y + 6, 30);
      y += 36;
      if (!x.open) continue;
      const inner = e.appendChild(document.createElement("div"));
      at(inner, y, 34 * x.tabs.length);
      inner.dataset.lane = String(x.g);
      for (const id of x.tabs) {
        add(inner, `t${id}`, id, 34);
        y += 34;
      }
    }
  }
  document.body.append(lane);
  return lane;
}

const tab = (id: number): InHand => ({ line: `t${id}`, tab: id });
const none: Place = { group: null, at: 0, into: null, before: null };

test("a tab goes between two others, and on top of one it makes a group", () => {
  // 1: 0 to 34, 2: gone, 3: 34 to 68.
  const l = list([1, 2, 3], "t2");
  expect(aimTabs(l, 3, tab(2), null)).toEqual({ ...none, at: 0, before: 1 });
  expect(aimTabs(l, 31, tab(2), null)).toEqual({ ...none, at: 1, before: 3 });
  expect(aimTabs(l, 65, tab(2), null)).toEqual({ ...none, at: 2 });
  expect(aimTabs(l, 400, tab(2), null)).toEqual({ ...none, at: 2 });
  // The gap stays open where it was.
  expect(aimTabs(l, 17, tab(2), { ...none, at: 2 })).toEqual({ ...none, at: 2, into: "t1" });
});

test("into a group by its name, between its tabs, and out again", () => {
  // Name 6 to 36, 5: 36 to 70, 6: 70 to 104, then 7.
  const l = list([{ g: 9, open: true, tabs: [5, 6] }, 7]);
  const held = tab(8);
  expect(aimTabs(l, 8, held, null)).toEqual({ ...none, at: 0, before: 5 });
  expect(aimTabs(l, 21, held, null).into).toBe("g9");
  expect(aimTabs(l, 34, held, null)).toEqual({ group: 9, at: 0, into: null, before: 5 });
  // In a group there is no other group to make.
  expect(aimTabs(l, 50, held, null)).toEqual({ group: 9, at: 0, into: null, before: 5 });
  expect(aimTabs(l, 100, held, null)).toEqual({ group: 9, at: 2, into: null, before: null });
  expect(aimTabs(l, 107, held, null)).toEqual({ ...none, at: 1, before: 7 });
});

test("a group that is shut is one line", () => {
  const l = list([{ g: 9, open: false, tabs: [5, 6] }, 7]);
  expect(aimTabs(l, 34, tab(8), null)).toEqual({ ...none, at: 1, before: 7 });
});

test("a whole group goes between the others, never into one", () => {
  const l = list([1, { g: 9, open: true, tabs: [5, 6] }, 7]);
  const held: InHand = { line: "g4", tab: null };
  for (let y = 0; y < 180; y += 3) {
    const to = aimTabs(l, y, held, null);
    expect([to.group, to.into]).toEqual([null, null]);
  }
  expect(aimTabs(l, 60, held, null)).toEqual({ ...none, at: 1, before: 5 });
});

test("a page of a split does not make a group with its own split", () => {
  const l = list([1, { s: [2, 3] }]);
  expect(aimTabs(l, 55, { line: null, tab: 3 }, null).into).toBeNull();
  expect(aimTabs(l, 55, tab(8), null).into).toBe("s2");
});

test("pinned tabs are in rows", () => {
  const tiles = [1, 2, 3, 4, 5].map((id, i) => {
    const e = document.createElement("i");
    e.dataset.pin = String(id);
    at(e, i < 4 ? 0 : 41, 36, (i % 4) * 50, 45);
    return e;
  });
  expect(aimPins(tiles, 60, 10)).toBe(2);
  expect(aimPins(tiles, 199, 10)).toBe(5);
  expect(aimPins(tiles, 60, 50)).toBeNull();
});
