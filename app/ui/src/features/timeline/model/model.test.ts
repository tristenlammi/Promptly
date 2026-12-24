import { describe, expect, it } from "vitest";
import type { Item } from "@/protocol";
import { parseAnsi, stripAnsi, tailLines } from "./ansi";
import { defaultExpanded } from "./collapse";
import { exploreLabel, summarizeChanges, turnOutcome, workingLabel } from "./describe";
import { follow, initialFollow, isAtBottom, unseenCount } from "./follow";
import { buildRows, reuseRows, type ItemShape } from "./rows";

function shape(id: string, turn: string, type: Item["kind"]["type"], parent: string | null = null): ItemShape {
  return { id, turn_id: turn, parent_id: parent, kind: { type } };
}

function input(list: ItemShape[], turnIds: string[]) {
  const items = Object.fromEntries(list.map((i) => [i.id, i]));
  return { rootIds: list.filter((i) => !i.parent_id).map((i) => i.id), itemIds: list.map((i) => i.id), items, turnIds };
}

describe("buildRows", () => {
  const list = [
    shape("u1", "t1", "user_message"),
    shape("r1", "t1", "file_read"),
    shape("s1", "t1", "search"),
    shape("r2", "t1", "file_read"),
    shape("w1", "t1", "web"),
    shape("a1", "t1", "assistant_message"),
    shape("u2", "t2", "user_message"),
    shape("td1", "t2", "todos"),
    shape("sa", "t2", "sub_agent"),
    shape("sa-fc", "t2", "file_change", "sa"),
    shape("r3", "t2", "file_read"),
    shape("fc", "t2", "file_change"),
    shape("td2", "t2", "todos"),
  ];

  it("groups by turn with a footer after each turn's last row", () => {
    const rows = buildRows(input(list, ["t1", "t2", "t3"]));
    expect(rows.map((r) => r.key)).toEqual([
      "item:u1",
      "explore:r1",
      "item:w1",
      "item:a1",
      "footer:t1",
      "item:u2",
      "item:td1",
      "item:sa",
      "item:r3",
      "item:fc",
      "item:td2",
      "footer:t2",
      // A turn that has started but has nothing yet still gets its (working) line.
      "footer:t3",
    ]);
    const firsts = rows.filter((r) => r.type !== "footer" && r.first).map((r) => r.key);
    expect(firsts).toEqual(["item:u1", "item:u2"]);
  });

  it("folds two or more consecutive reads/searches into one explore group, not a single one", () => {
    const rows = buildRows(input(list, ["t1", "t2"]));
    const explore = rows.find((r) => r.type === "explore");
    expect(explore && explore.type === "explore" ? explore.itemIds : null).toEqual(["r1", "s1", "r2"]);
    expect(rows.find((r) => r.key === "item:r3")).toBeTruthy();
  });

  it("keeps sub-agent children out of the top level but counts their changes in the footer", () => {
    const rows = buildRows(input(list, ["t1", "t2"]));
    expect(rows.some((r) => r.key === "item:sa-fc")).toBe(false);
    const footer = rows.find((r) => r.key === "footer:t2");
    expect(footer?.type === "footer" ? footer.fileChangeIds : null).toEqual(["sa-fc", "fc"]);
    expect(footer?.type === "footer" ? footer.lastItemId : null).toBe("td2");
  });

  it("marks a to-do list replaced by a later one in the same turn", () => {
    const rows = buildRows(input(list, ["t1", "t2"]));
    const sup = (k: string) => {
      const r = rows.find((x) => x.key === k);
      return r?.type === "item" ? r.superseded : null;
    };
    expect(sup("item:td1")).toBe(true);
    expect(sup("item:td2")).toBe(false);
  });

  it("does not split an explore run across turns", () => {
    const rows = buildRows(input([shape("x", "t1", "file_read"), shape("y", "t2", "file_read")], ["t1", "t2"]));
    expect(rows.map((r) => r.key)).toEqual(["item:x", "footer:t1", "item:y", "footer:t2"]);
  });

  it("reuses unchanged rows so memoised rows do not re-render", () => {
    const a = buildRows(input(list.slice(0, 6), ["t1"]));
    const b = reuseRows(a, buildRows(input(list.slice(0, 7), ["t1", "t2"])));
    expect(b[0]).toBe(a[0]);
    expect(b[1]).toBe(a[1]);
  });
});

describe("stick to the bottom", () => {
  const m = (scrollTop: number) => ({ scrollTop, scrollHeight: 2000, clientHeight: 500 });

  it("knows the bottom, with some slack", () => {
    expect(isAtBottom(m(1500))).toBe(true);
    expect(isAtBottom(m(1480))).toBe(true);
    expect(isAtBottom(m(1400))).toBe(false);
  });

  it("follows until the person scrolls up, then counts new items, and follows again at the bottom", () => {
    let s = initialFollow(10);
    // Content grew or the code scrolled: still following.
    s = follow(s, { type: "scroll", atBottom: false, byPerson: false, itemCount: 11 });
    expect(s.following).toBe(true);
    // The person scrolled up.
    s = follow(s, { type: "scroll", atBottom: false, byPerson: true, itemCount: 11 });
    expect(s.following).toBe(false);
    expect(unseenCount(s, 14)).toBe(3);
    // Back at the bottom by themselves.
    s = follow(s, { type: "scroll", atBottom: true, byPerson: true, itemCount: 14 });
    expect(s.following).toBe(true);
    expect(unseenCount(s, 20)).toBe(0);
  });

  it("stops at once on a wheel up, and jump brings it back", () => {
    let s = follow(initialFollow(5), { type: "person-up", itemCount: 5 });
    expect(s.following).toBe(false);
    s = follow(s, { type: "jump", itemCount: 9 });
    expect(s).toEqual({ following: true, seenCount: 9 });
  });
});

describe("collapse defaults", () => {
  const item = (kind: Item["kind"], status: Item["status"] = "completed") => ({ kind, status });
  const cmd = (exit: number | null): Item["kind"] => ({ type: "command", command: "ls", cwd: null, output: "", exit_code: exit, duration_ms: null });

  it("opens running and failed commands, closes the rest", () => {
    expect(defaultExpanded(item(cmd(null), "in_progress"))).toBe(true);
    expect(defaultExpanded(item(cmd(1)))).toBe(true);
    expect(defaultExpanded(item(cmd(0), "failed"))).toBe(true);
    expect(defaultExpanded(item(cmd(0)))).toBe(false);
  });

  it("keeps a finished turn short", () => {
    expect(defaultExpanded(item({ type: "reasoning", text: "hm" }))).toBe(false);
    expect(defaultExpanded(item({ type: "file_read", paths: ["a"] }))).toBe(false);
    expect(defaultExpanded(item({ type: "tool", name: "x", server: null, title: null, input: {}, output: null }))).toBe(false);
    expect(defaultExpanded(item({ type: "sub_agent", name: null, prompt: "p", summary: null, model: null }))).toBe(false);
    expect(defaultExpanded(item({ type: "sub_agent", name: null, prompt: "p", summary: null, model: null }, "in_progress"))).toBe(false);
    expect(defaultExpanded(item({ type: "todos", entries: [] }))).toBe(true);
    expect(defaultExpanded(item({ type: "todos", entries: [] }), { superseded: true })).toBe(false);
  });
});

describe("ansi", () => {
  it("turns SGR codes into styled spans", () => {
    const spans = parseAnsi("ok \x1b[31;1mFAIL\x1b[0m done");
    expect(spans).toEqual([{ text: "ok " }, { text: "FAIL", fg: "red", bold: true }, { text: " done" }]);
  });

  it("drops other escapes and applies carriage returns", () => {
    expect(stripAnsi("\x1b[2K10%\r50%\r100%\nnext")).toBe("100%\nnext");
    expect(parseAnsi("\x1b[38;5;196mred\x1b[39m")[0]).toEqual({ text: "red", fg: "red" });
  });

  it("keeps only the last lines of a long output", () => {
    const text = Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n");
    const t = tailLines(text, 3);
    expect(t.text).toBe("line 7\nline 8\nline 9");
    expect(t.hidden).toBe(7);
    expect(tailLines("a\nb", 5)).toEqual({ text: "a\nb", hidden: 0 });
  });
});

describe("describe", () => {
  it("summarises changed files once per path", () => {
    const fd = (path: string, added: number, removed: number) => ({ path, old_path: null, change: "modified" as const, added, removed, binary: false, patch: null });
    expect(summarizeChanges([[fd("a", 1, 2), fd("b", 3, 0)], [fd("a", 1, 0)]])).toEqual({ files: 2, added: 5, removed: 2 });
  });

  it("labels explore groups", () => {
    const it = (kind: Item["kind"]): Item => ({ id: "x", thread_id: "t", turn_id: "u", seq: 1, status: "completed", created_at: 0, completed_at: 1, parent_id: null, kind });
    expect(exploreLabel([it({ type: "file_read", paths: ["a", "b"] }), it({ type: "search", query: "q", path: null, summary: null }), it({ type: "file_read", paths: ["a"] })])).toBe(
      "Explored 2 files, 1 search",
    );
  });

  it("says what a running turn is doing", () => {
    const base = { id: "x", thread_id: "t", turn_id: "u", seq: 1, created_at: 0, completed_at: null, parent_id: null } as const;
    expect(workingLabel(undefined).label).toBe("Working");
    expect(workingLabel({ ...base, status: "in_progress", kind: { type: "tool", name: "q", server: "pg", title: "Count rows", input: {}, output: null } }).label).toBe("Count rows");
    expect(workingLabel({ ...base, status: "in_progress", kind: { type: "assistant_message", text: "hi" } }).quiet).toBe(true);
  });

  it("states interrupted and failed turns plainly", () => {
    const turn = { id: "u", thread_id: "t", started_at: 0, completed_at: 12_000, checkpoint_before: null, checkpoint_after: null, usage: null, error: null };
    expect(turnOutcome({ ...turn, status: "completed" }).text).toBe("Worked for 12s");
    expect(turnOutcome({ ...turn, status: "interrupted" })).toEqual({ text: "Stopped after 12s", tone: "warning" });
    expect(turnOutcome({ ...turn, status: "failed" }).tone).toBe("danger");
    expect(turnOutcome({ ...turn, status: "completed", completed_at: 2 * 3_600_000 + 5 * 60_000 }).text).toBe("Worked for 2h 05m");
  });
});
