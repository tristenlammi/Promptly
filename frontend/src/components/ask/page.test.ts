import { describe, expect, it } from "vitest";

import { pageNow, pageOf, refOf } from "./page";

const note = { app: "notes", open: { name: "Shopping", ref: { kind: "note", id: "n1" } } };

describe("what the panel knows about the page", () => {
  it("takes the innermost page that says something", () => {
    expect(pageNow("/notes", { 1: { app: "notes" }, 2: note })).toEqual(note);
    expect(pageNow("/notes", {})).toEqual({ app: "notes" });
    expect(pageNow("/somewhere", {})).toBeNull();
  });

  it("knows the more exact address first", () => {
    expect(pageOf("/files/photos/albums")?.app).toBe("photos");
    expect(pageOf("/files/folder/x")?.app).toBe("files");
    expect(pageOf("/chatter")).toBeNull();
  });

  it.each(["/rooms", "/rooms/s/1/r/2", "/porch", "/porch/p/9", "/passwords", "/vault"])("sends nothing from %s, whatever is said there", (path) => {
    const page = pageNow(path, { 1: note, 2: { app: "rooms", open: { name: "Family", ref: { kind: "room", id: "r" } } } });
    expect(page?.closed).toBe(true);
    expect(page?.open).toBeUndefined();
    expect(refOf(page, false)).toBeNull();
  });

  it("sends a closed page's nothing even from an open address", () => {
    expect(refOf(pageNow("/today", { 1: { app: "rooms", closed: true, open: note.open } }), false)).toBeNull();
  });

  it("never sends the name, and nothing once it's taken off", () => {
    expect(refOf(note, false)).toEqual({ app: "notes", kind: "note", id: "n1" });
    expect(JSON.stringify(refOf(note, false))).not.toContain("Shopping");
    expect(refOf(note, true)).toBeNull();
  });
});
