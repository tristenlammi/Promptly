import { describe, expect, it } from "vitest";
import type { Item, Thread, Turn } from "@/protocol";
import { applyDelta, applyItem, applyTurn, fromSnapshot } from "./timeline";

const thread = {
  id: "t1",
  project_id: "p1",
  title: "T",
  status: "idle",
  provider_id: "claude",
  model: null,
  effort: null,
  mode: "build",
  access: "auto_edit",
  workspace: { kind: "local", path: "/x", branch: null, base_branch: null },
  created_at: 0,
  updated_at: 0,
  archived: false,
  unread: false,
  usage: null,
  preview: null,
} satisfies Thread;

function item(id: string, seq: number, kind: Item["kind"], parent_id: string | null = null): Item {
  return { id, thread_id: "t1", turn_id: "u1", seq, status: "in_progress", created_at: seq, completed_at: null, parent_id, kind };
}

const turn: Turn = {
  id: "u1",
  thread_id: "t1",
  status: "running",
  started_at: 10,
  completed_at: null,
  checkpoint_before: null,
  checkpoint_after: null,
  usage: null,
  error: null,
};

describe("timeline state", () => {
  it("orders a snapshot by seq and separates sub-agent children", () => {
    const s = fromSnapshot({
      thread,
      turns: [turn],
      items: [
        item("c", 3, { type: "notice", text: "child" }, "b"),
        item("a", 1, { type: "assistant_message", text: "hi" }),
        item("b", 2, { type: "sub_agent", name: null, prompt: "p", summary: null, model: null }),
      ],
    });
    expect(s.itemIds).toEqual(["a", "b", "c"]);
    expect(s.rootIds).toEqual(["a", "b"]);
    expect(s.childIds).toEqual({ b: ["c"] });
    expect(s.turnIds).toEqual(["u1"]);
  });

  it("appends deltas to the right field and leaves other items alone", () => {
    let s = fromSnapshot({ thread, turns: [], items: [] });
    s = applyItem(s, item("m", 1, { type: "assistant_message", text: "" }));
    s = applyItem(s, item("c", 2, { type: "command", command: "ls", cwd: null, output: "", exit_code: null, duration_ms: null }));
    s = applyItem(s, item("p", 3, { type: "plan", markdown: "# " }));
    s = applyItem(s, item("t", 4, { type: "tool", name: "x", server: null, title: null, input: {}, output: null }));
    const cmdBefore = s.items.c;
    const idsBefore = s.rootIds;

    s = applyDelta(s, { item_id: "m", field: "text", text: "Hel" });
    s = applyDelta(s, { item_id: "m", field: "text", text: "lo" });
    expect(s.items.m!.kind).toMatchObject({ text: "Hello" });
    expect(s.items.c).toBe(cmdBefore);
    expect(s.rootIds).toBe(idsBefore);

    s = applyDelta(s, { item_id: "c", field: "output", text: "a\n" });
    s = applyDelta(s, { item_id: "p", field: "text", text: "Plan" });
    s = applyDelta(s, { item_id: "t", field: "output", text: "ok" });
    expect(s.items.c!.kind).toMatchObject({ output: "a\n" });
    expect(s.items.p!.kind).toMatchObject({ markdown: "# Plan" });
    expect(s.items.t!.kind).toMatchObject({ output: "ok" });
  });

  it("ignores a delta for an unknown item or a field the item does not have", () => {
    const s = applyItem(fromSnapshot({ thread, turns: [], items: [] }), item("m", 1, { type: "assistant_message", text: "x" }));
    expect(applyDelta(s, { item_id: "nope", field: "text", text: "y" })).toBe(s);
    expect(applyDelta(s, { item_id: "m", field: "output", text: "y" })).toBe(s);
  });

  it("replaces a whole item in place and inserts late items by seq", () => {
    let s = fromSnapshot({ thread, turns: [], items: [] });
    s = applyItem(s, item("a", 1, { type: "assistant_message", text: "" }));
    s = applyItem(s, item("c", 3, { type: "assistant_message", text: "" }));
    s = applyItem(s, item("b", 2, { type: "assistant_message", text: "" }));
    expect(s.rootIds).toEqual(["a", "b", "c"]);
    const ids = s.rootIds;
    s = applyItem(s, { ...item("b", 2, { type: "assistant_message", text: "done" }), status: "completed" });
    expect(s.rootIds).toBe(ids);
    expect(s.items.b!.status).toBe("completed");
  });

  it("adds and updates turns", () => {
    let s = fromSnapshot({ thread, turns: [], items: [] });
    s = applyTurn(s, turn);
    s = applyTurn(s, { ...turn, status: "completed" });
    expect(s.turnIds).toEqual(["u1"]);
    expect(s.turns.u1!.status).toBe("completed");
  });
});
