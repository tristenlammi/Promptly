import { describe, expect, it } from "vitest";
import type { PpBookmark } from "@/lib/shell";
import { appOf, named } from "./apps";
import { findMark, holds, placeOf, putMark, spot } from "./sort";

const m = (id: string, children?: PpBookmark[]): PpBookmark => (children ? { id, title: id, children } : { id, title: id, url: `https://${id}.example/` });
const tree = [m("bar", [m("a"), m("b"), m("f", [m("x"), m("y")]), m("c")]), m("other", [])];
const names = (list: PpBookmark[], id: string) => findMark(list, id)!.mark.children!.map((c) => c.id).join("");

describe("bookmarks", () => {
  it("are found with the folder they are in", () => {
    expect(findMark(tree, "y")).toMatchObject({ parent: { id: "f" }, at: 1 });
    expect(findMark(tree, "none")).toBeNull();
    expect(holds(tree[0]!, "y")).toBe(true);
    expect(holds(m("a"), "y")).toBe(false);
  });

  it("move along a folder and into another", () => {
    const a = findMark(tree, "a")!.mark;
    expect(names(putMark(tree, a, "bar", 2), "bar")).toBe("bfac");
    const inside = putMark(tree, a, "f", 1);
    expect([names(inside, "bar"), names(inside, "f")]).toEqual(["bfc", "xay"]);
    // What was there is left as it was.
    expect(names(tree, "bar")).toBe("abfc");
  });

  it("are counted as the browser counts them", () => {
    const bar = tree[0]!.children!;
    // To after "b", held is "a": the browser wants the place "f" has now.
    expect(placeOf(bar, "a", 1)).toBe(2);
    expect(placeOf(bar, "c", 0)).toBe(0);
    expect(placeOf(bar, "a", 9)).toBe(4);
    expect(placeOf(bar, null, 1)).toBe(1);
  });

  it("join in the middle and slot in at the edges", () => {
    expect(spot(50, 0, 100, false, true)).toBe("into");
    expect([spot(10, 0, 100, true, true), spot(95, 0, 100, true, true)]).toEqual(["before", "after"]);
    expect(spot(45, 0, 100, false, false)).toBe("before");
  });
});

describe("the person's Promptly apps", () => {
  const server = "https://home.example";
  it("are known by how they were opened, or by their address", () => {
    expect(appOf("https://home.example/rooms/dm", server)).toBe("rooms");
    expect(appOf("https://home.example/app/1234/", server, "tasks")).toBe("tasks");
    expect(appOf("https://home.example/chat", server)).toBe("promptly");
    expect(appOf("https://other.example/rooms/", server, "rooms")).toBeNull();
    expect(appOf("https://home.example/rooms/", null)).toBeNull();
  });
  it("are named when the page is not", () => {
    const tab = { id: 1, url: "https://home.example/files/", title: "Promptly", app: "files" } as Parameters<typeof named>[0];
    expect(named(tab, server).title).toBe("Files");
    expect(named({ ...tab, title: "Holiday.docx" }, server).title).toBe("Holiday.docx");
  });
});
