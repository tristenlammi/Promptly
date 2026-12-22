import { describe, expect, it } from "vitest";
import type { Item, Thread } from "@/protocol";
import { askedOf, isDelegation, runOf } from "./HelperRun";

const item = (input: unknown, created_at = 1000): Item => ({
  id: "i1",
  thread_id: "lead",
  turn_id: "t1",
  seq: 1,
  status: "in_progress",
  created_at,
  completed_at: null,
  parent_id: null,
  kind: { type: "tool", name: "delegate", server: "team", title: null, input: input as never, output: null },
});

const run = (id: string, of: string, name: string, task: string, created_at: number): Thread =>
  ({ id, helper: { of, name, task }, created_at, status: "running", provider_id: "gemini", workspace: { kind: "local", path: "/p" } }) as unknown as Thread;

describe("a delegation in the timeline", () => {
  it("is the team's delegate tool and nothing else", () => {
    expect(isDelegation(item({}))).toBe(true);
    const other = item({});
    (other.kind as { server: string | null }).server = "github";
    expect(isDelegation(other)).toBe(false);
  });

  it("reads what was asked, whatever shape the input has", () => {
    expect(askedOf({ helper: " reader ", title: " The count ", task: " Count. ", run: "" })).toEqual({ helper: "reader", title: "The count", task: "Count.", run: null });
    expect(askedOf(null)).toEqual({ helper: null, title: null, task: "", run: null });
  });

  it("finds the helper's thread: by helper and task, the nearest in time; or the run named", () => {
    const threads = {
      a: run("a", "lead", "reader", "Count.", 400),
      b: run("b", "lead", "reader", "Count.", 1010),
      c: run("c", "lead", "writer", "Count.", 1000),
      d: run("d", "other", "reader", "Count.", 1000),
    };
    expect(runOf(threads, item({ helper: "reader", task: "Count." }), askedOf({ helper: "reader", task: "Count." }))?.id).toBe("b");
    expect(runOf(threads, item({}), askedOf({ helper: "reader", task: "Something else." }))).toBeUndefined();
    expect(runOf(threads, item({}), askedOf({ run: "a", task: "More." }))?.id).toBe("a");
    // Another thread's run is not shown here.
    expect(runOf(threads, item({}), askedOf({ run: "d", task: "More." }))).toBeUndefined();
    // A long task is matched as the engine keeps it: cut.
    const long = "x".repeat(2500);
    const cut = { e: run("e", "lead", "reader", `${"x".repeat(2000)}…`, 1000) };
    expect(runOf(cut, item({}), askedOf({ helper: "reader", task: long }))?.id).toBe("e");
  });
});
