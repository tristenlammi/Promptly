// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatMessage } from "@/api/types";
import { askItem } from "@/items/ask";

import { withOwn } from "./engine";
import { ask, fitWidth, NARROWEST, onAskChanged, sayChanged, useAsk, WIDEST } from "./state";
import { closedLine, ideasFor, nameOf, toFinish } from "./words";

const row = (id: string, conversation_id = "c") => ({ id, conversation_id, role: "user", content: id }) as unknown as ChatMessage;

describe("what's on screen when the server answers", () => {
  it("keeps what was typed and isn't known there yet", () => {
    expect(withOwn([row("1")], [row("1"), row("optimistic-2")], "c", false).map((m) => m.id)).toEqual(["1", "optimistic-2"]);
  });

  it("keeps the rows of an answer that is coming in, of this conversation only", () => {
    expect(withOwn([row("1")], [row("2"), row("3", "other")], "c", true).map((m) => m.id)).toEqual(["1", "2"]);
    expect(withOwn([row("1")], [row("2")], "c", false).map((m) => m.id)).toEqual(["1"]);
  });
});

describe("opening it", () => {
  beforeEach(() => useAsk.setState({ open: false, seeds: [], tall: false }));

  it("hands over questions in their order", () => {
    ask({ text: "first" });
    ask({ text: "second", send: false });
    expect(useAsk.getState().open).toBe(true);
    expect(useAsk.getState().take()).toMatchObject({ text: "first" });
    expect(useAsk.getState().take()).toMatchObject({ text: "second", send: false });
    expect(useAsk.getState().take()).toBeNull();
  });

  it("is never wider than half the window", () => {
    expect(fitWidth(100, 2000)).toBe(NARROWEST);
    expect(fitWidth(900, 2000)).toBe(WIDEST);
    expect(fitWidth(600, 1000)).toBe(500);
  });

  it("tells open pages what changed", () => {
    const seen = vi.fn();
    const off = onAskChanged(seen);
    sayChanged({ tool: "use_item", item: "f1" });
    off();
    sayChanged({ tool: "use_item" });
    expect(seen.mock.calls).toEqual([[{ tool: "use_item", item: "f1" }]]);
  });
});

describe("its words", () => {
  it("names the open thing, else the app", () => {
    expect(nameOf({ app: "notes", open: { name: "Shopping", ref: { kind: "note", id: "n" } } }, [])).toBe("Shopping");
    expect(nameOf({ app: "files" }, [])).toBe("Files");
  });

  it("says it can't see a closed page, and offers nothing about it", () => {
    for (const app of ["rooms", "porch", "passwords"]) expect(closedLine(app)).toMatch(/can't see/);
    expect(ideasFor({ app: "rooms", closed: true, ideas: ["Read this"] })).not.toContain("Read this");
  });

  it("gives at most three ideas, and knows which one is to be finished", () => {
    expect(ideasFor({ app: "x", ideas: ["1", "2", "3", "4"] })).toHaveLength(3);
    expect(toFinish("For lunch I had…")).toBe(true);
    expect(toFinish("Plan my day")).toBe(false);
  });

  it("an app's file goes by its id, and nothing that logs is asked by itself", () => {
    const page = askItem({ file_id: "f", kind: "health", title: "Health" });
    expect(page.open?.ref).toEqual({ kind: "item", id: "f" });
    expect(page.ideas?.length).toBeGreaterThan(0);
    // Health's are questions about your own records, so one touch can't write.
    for (const idea of page.ideas ?? []) expect(idea.endsWith("?")).toBe(true);
    expect(askItem({ file_id: "f", kind: "budget", title: "Budget" }).ideas?.find((i) => i.startsWith("I spent"))).toMatch(/…$/);
  });
});
