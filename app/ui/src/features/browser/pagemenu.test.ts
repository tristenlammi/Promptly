import { describe, expect, it, vi } from "vitest";
import type { PpMenuItem, PpPageMenu, PpWebState, PpWebTab } from "@/lib/shell";
import { entries } from "./PageMenu";

const tab = { id: 1, url: "https://example.org/", title: "Example", back: false, forward: true, private: false } as PpWebTab;
const state = { tabs: [tab], splits: [], active: 1, extension: true, private: false } as unknown as PpWebState;
const item = (name: string, on = true): PpMenuItem => ({ name, label: name, command: name.length, on, checked: false, items: [] });
const menu = (m: Partial<PpPageMenu>): PpPageMenu => ({ id: 1, no: 1, x: 0, y: 0, kind: "page", editable: false, link: null, link_text: null, source: null, selection: null, items: [], ...m });
const names = (m: Partial<PpPageMenu>, s = state) => entries(menu(m), tab, s, vi.fn()).map((e) => e.label ?? "-");

describe("the right button on a page", () => {
  it("has the page's own entries only where nothing else was pressed", () => {
    expect(names({ items: [item("inspectElement")] }).slice(0, 3)).toEqual(["Back", "Forward", "Load again"]);
    const link = names({ link: "https://example.org/two", items: [item("saveLinkAs")] });
    expect(link).toEqual(["Open in a new tab", "Quick look", "Open beside this page", "Open in a private window", "-", "Copy the link", "Save what it leads to…"]);
  });

  it("offers what the engine can do now, and nothing that is off", () => {
    expect(names({ editable: true, items: [item("undo", false), item("cut", false), item("paste"), item("selectAll")] })).toEqual(["Paste", "Select all"]);
    // The engine's own name for it has a slip in it.
    expect(names({ kind: "video", items: [item("pictureInPciture"), item("loop", false)] })).toEqual(["Watch in a floating window"]);
    expect(names({ kind: "video", items: [item("loop", false)] })).toContain("Load again");
  });

  it("keeps nothing and asks nobody in a private window", () => {
    const own = { ...state, private: true };
    expect(names({ selection: "blue kettles" }, own)).toEqual(['Search for "blue kettles"']);
    expect(names({ selection: "blue kettles" })).toEqual(['Search for "blue kettles"', "Ask about it", "Save to Notes"]);
    expect(names({ link: "https://example.org/two" }, own)).not.toContain("Open in a private window");
  });

  it("never opens an address that is not of the web", () => {
    expect(names({ link: "javascript:alert(1)" })).toEqual(["Copy the link"]);
    expect(names({ link: "mailto:sam@example.org" })).toEqual(["Copy the address"]);
  });
});
