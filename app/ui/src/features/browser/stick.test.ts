import { afterEach, describe, expect, it } from "vitest";
import { amongPins, type Bar, LINE, lies, loose, onBar, PULL, pulled, readBar } from "./stick";

const bar: Bar = {
  whole: { left: 0, top: 40, right: 236, bottom: 700 },
  list: { left: 8, top: 100, right: 228, bottom: 304 },
  pins: { left: 8, top: 48, right: 228, bottom: 82, width: 50, height: 34 },
  lane: { left: 8, right: 228 },
};

describe("a tab in hand", () => {
  it("stays on the bar until it is clearly pulled away, and comes back over the bar itself", () => {
    expect(pulled(bar, 236 + PULL - 1, 150, false)).toBe(false);
    expect(pulled(bar, 236 + PULL + 1, 150, false)).toBe(true);
    expect(pulled(bar, 250, 150, true)).toBe(true);
    expect(pulled(bar, 230, 150, true)).toBe(false);
    // Upwards are the bookmarks; under it there is nothing.
    expect(pulled(bar, 100, 40 - PULL - 1, false)).toBe(true);
    expect(pulled(bar, 100, 5000, false)).toBe(false);
  });

  it("slides up and down the list only", () => {
    for (const x of [-30, 20, 200, 270]) expect(lies(bar, x, 170, 12, false)).toEqual({ x: 8, y: 158, width: 220, height: LINE, tile: false, off: false });
    expect(lies(bar, 20, 2000, 12, false).y).toBe(304 - LINE);
    expect(lies(bar, 20, 0, 12, false).y).toBe(100);
  });

  it("aims at the end of the list from anywhere under it", () => {
    expect(onBar(bar, 100, 2000)).toEqual({ x: 100, y: 303 });
    expect(onBar(bar, 260, 10)).toEqual({ x: 235, y: 49 });
    expect(onBar({ ...bar, pins: null }, 100, 10).y).toBe(72);
  });

  it("is as big off the bar as on it, and held where it was taken", () => {
    const on = lies(bar, 100, 170, 12, false);
    const off = loose(bar, 400, 170, { x: 92, y: 12 });
    expect([off.width, off.height]).toEqual([on.width, on.height]);
    expect(off).toMatchObject({ x: 308, y: 158, off: true });
    // With only icons at the side it is no wider than one.
    expect(loose({ ...bar, lane: { left: 8, right: 44 } }, 400, 170, { x: 92, y: 12 }).x).toBe(372);
  });

  it("does not go to and fro at the edge of the pinned ones", () => {
    for (const y of [79, 85, 95]) expect([amongPins(bar.pins!, y, false), amongPins(bar.pins!, y, true)]).toEqual([false, true]);
    expect(amongPins(bar.pins!, 70, false)).toBe(true);
    expect(amongPins(bar.pins!, 97, true)).toBe(false);
  });

  it("is a tile among the pinned ones, and does not leave them", () => {
    expect(lies(bar, 100, 60, 12, true)).toEqual({ x: 75, y: 48, width: 50, height: 34, tile: true, off: false });
    expect(lies(bar, 235, 60, 12, true).x).toBe(178);
    // Nothing pinned yet: still a line, over the list.
    expect(lies({ ...bar, pins: null }, 100, 60, 12, true)).toMatchObject({ y: 72, tile: false });
  });
});

describe("the bar on the screen", () => {
  afterEach(() => (document.body.innerHTML = ""));
  const put = (e: Element | null, left: number, top: number, width: number, height: number) => (e!.getBoundingClientRect = () => new DOMRect(left, top, width, height));

  it("ends over the button for a new tab", () => {
    document.body.innerHTML = `<div class="br"><aside class="tabs"><div class="tl"><div data-lane=""><div class="ln"><div class="in"></div></div><div class="ln"><button class="new"></button></div></div></div></aside></div>`;
    const q = (s: string) => document.querySelector(s);
    put(q(".tabs"), 0, 0, 236, 600);
    put(q(".tl"), 8, 50, 220, 500);
    put(q('[data-lane=""]'), 8, 50, 220, 136);
    put(q(".new"), 8, 152, 220, 34);
    expect(readBar()).toMatchObject({ list: { top: 50, bottom: 152 }, pins: null, lane: { left: 8, right: 228 } });
    // A long one ends where it is no longer seen.
    put(q('[data-lane=""]'), 8, -300, 220, 2000);
    expect(readBar()!.list.bottom).toBe(550);
  });
});
