import { describe, expect, it } from "vitest";
import type { Item } from "@/protocol";
import { ownToolLabel, workSummary } from "./describe";
import { buildRows } from "./rows";
import { foldRows, visibleRows } from "./work";

type Spec = [id: string, type: Item["kind"]["type"], extra?: object];

function rows(list: Spec[], opts: { running?: boolean; waiting?: string[] } = {}) {
  const items = Object.fromEntries(list.map(([id, type, extra]) => [id, { id, turn_id: "t", parent_id: null, kind: { type, ...extra } as Item["kind"] }]));
  const ids = list.map(([id]) => id);
  return foldRows(buildRows({ rootIds: ids, itemIds: ids, items, turnIds: ["t"] }), {
    kindOf: (id) => items[id]?.kind,
    running: new Set(opts.running ? ["t"] : []),
    waiting: new Set(opts.waiting ?? []),
  });
}
const closed = (...a: Parameters<typeof rows>) => visibleRows(rows(...a), () => false).map((r) => r.key);

const TURN: Spec[] = [
  ["u", "user_message"],
  ["s", "search"],
  ["c", "command"],
  ["m1", "assistant_message"],
  ["ap", "approval"],
  ["c2", "command"],
  ["m2", "assistant_message"],
];

describe("folding a turn's steps", () => {
  it("leaves the message, one line and the answer of a finished turn", () => {
    expect(closed(TURN)).toEqual(["item:u", "work:s", "item:m2", "footer:t"]);
  });

  it("shows every step, in order, once the line is opened", () => {
    expect(visibleRows(rows(TURN), () => true).map((r) => r.key)).toEqual(["item:u", "work:s", "item:s", "item:c", "item:m1", "item:ap", "item:c2", "item:m2", "footer:t"]);
  });

  it("keeps a request that waits for an answer in view, and folds it once answered", () => {
    const now = TURN.slice(0, 5);
    expect(closed(now, { running: true, waiting: ["ap"] })).toEqual(["item:u", "work:s", "item:m1", "item:ap", "footer:t"]);
    expect(closed(now, { running: true })).toEqual(["item:u", "work:s", "item:m1", "footer:t"]);
  });

  it("does not fold a single finished step, but folds it while the turn goes on", () => {
    const one: Spec[] = [["u", "user_message"], ["r", "reasoning"], ["m", "assistant_message"]];
    expect(closed(one)).toEqual(["item:u", "item:r", "item:m", "footer:t"]);
    expect(closed(one, { running: true })).toEqual(["item:u", "work:r", "item:m", "footer:t"]);
  });

  it("keeps the line's key when what was the last thing said folds too", () => {
    const said: Spec[] = [["u", "user_message"], ["m1", "assistant_message"], ["c", "command"]];
    expect(closed(said, { running: true })).toEqual(["item:u", "work:m1", "item:m1", "footer:t"]);
    expect(closed([...said, ["m2", "assistant_message"]], { running: true })).toEqual(["item:u", "work:m1", "item:m2", "footer:t"]);
  });

  it("never folds a question, a plan or an error, nor what was said just before", () => {
    const list: Spec[] = [
      ["u", "user_message"],
      ["a", "command"],
      ["b", "command"],
      ["m1", "assistant_message"],
      ["q", "question"],
      ["e", "error"],
    ];
    expect(closed(list)).toEqual(["item:u", "work:a", "item:m1", "item:q", "item:e", "footer:t"]);
  });

  it("folds work handed to helpers with the other steps, also while they work", () => {
    const list: Spec[] = [
      ["u", "user_message"],
      ["d", "tool", { server: "team", name: "delegate" }],
      ["d2", "tool", { server: "team", name: "delegate" }],
      ["m", "assistant_message"],
    ];
    expect(closed(list, { running: true })).toEqual(["item:u", "work:d", "item:m", "footer:t"]);
    expect(closed(list)).toEqual(["item:u", "work:d", "item:m", "footer:t"]);
  });

  it("shows the to-do list and helper agents while the turn goes on, and folds them after", () => {
    const list: Spec[] = [["u", "user_message"], ["t1", "todos"], ["c", "command"], ["sa", "sub_agent"], ["t2", "todos"]];
    expect(closed(list, { running: true })).toEqual(["item:u", "work:t1", "item:sa", "item:t2", "footer:t"]);
    expect(closed(list)).toEqual(["item:u", "work:t1", "footer:t"]);
  });

  it("leaves the room above a turn to the line when the turn starts with work", () => {
    const [line, step] = rows([["a", "command"], ["b", "command"]]);
    expect(line).toMatchObject({ type: "work", first: true, live: false });
    expect(step).toMatchObject({ key: "item:a", first: false, fold: "work:a" });
  });
});

it("goes on for the latest stretch of a running turn only", () => {
  const list: Spec[] = [["a", "command"], ["b", "command"], ["e", "error"], ["c", "command"]];
  expect(rows(list, { running: true }).flatMap((r) => (r.type === "work" ? [r.live] : []))).toEqual([false, true]);
});

describe("what the line says", () => {
  const item = (kind: object, status = "completed") => ({ status, kind }) as unknown as Item;
  it("adds up the steps, each file once, and counts what failed", () => {
    expect(
      workSummary([
        item({ type: "file_read", paths: ["a", "b"] }),
        item({ type: "file_read", paths: ["a"] }),
        item({ type: "search" }),
        item({ type: "command", exit_code: 0 }),
        item({ type: "command", exit_code: 1 }),
        item({ type: "reasoning" }),
        item({ type: "tool", server: "team", name: "delegate" }),
      ]),
    ).toEqual({ text: "read 2 files, 1 search, ran 2 commands, handed 1 task to helpers", failed: 1 });
  });

  it("names the app's own tools in words, and leaves others alone", () => {
    expect(ownToolLabel({ server: "project", name: "map" }, "completed")).toBe("Read the project's map");
    expect(ownToolLabel({ server: "team", name: "team" }, "in_progress")).toBe("Checking the team");
    expect(ownToolLabel({ server: "blender", name: "map" }, "completed")).toBeNull();
  });
});
