import { describe, expect, it } from "vitest";
import type { Helper, Thread, Usage } from "@/protocol";
import { workingRuns } from "./HelpersStrip";
import { handover, mergeTeam } from "./team";
import { sumUsage, turnsWithin } from "./usage";

const helper = (name: string, provider_id = "gemini"): Helper => ({ name, provider_id, model: null, effort: null, description: "d", instructions: "", own_copy: false });

describe("a message for a helper", () => {
  const team = [helper("gem"), helper("quick-1")];

  it("is @name first, then the task, when the name is a helper's", () => {
    expect(handover("@gem summarise src/cart.js", team)).toEqual({ helper: "gem", task: "summarise src/cart.js" });
    expect(handover("  @quick-1 count\nthe lines \n", team)).toEqual({ helper: "quick-1", task: "count\nthe lines" });
  });

  it("is for the thread's own agent otherwise", () => {
    // A file is mentioned the same way.
    expect(handover("@src/cart.js what is this", team)).toBeNull();
    expect(handover("@nobody do it", team)).toBeNull();
    expect(handover("ask @gem to do it", team)).toBeNull();
    expect(handover("@gem", team)).toBeNull();
    expect(handover("@gem   ", team)).toBeNull();
    expect(handover("@gem do it", [])).toBeNull();
  });
});

describe("a thread's team", () => {
  it("is the helpers for every project and the project's own; the project's wins a shared name", () => {
    const mine = helper("gem", "codex");
    expect(mergeTeam([helper("gem"), helper("quick")], [mine])).toEqual([helper("quick"), mine]);
  });

  it("lists the helpers working for a thread now, oldest first", () => {
    const run = (id: string, of: string, status: string, created_at: number) => ({ id, status, created_at, helper: { of, name: id, task: "t" } }) as unknown as Thread;
    const byId = { a: run("a", "lead", "idle", 1), b: run("b", "lead", "needs_you", 3), c: run("c", "lead", "running", 2), d: run("d", "other", "running", 1) };
    expect(workingRuns(byId, "lead").map((t) => t.id)).toEqual(["c", "b"]);
  });
});

describe("what helpers used", () => {
  const u = (input: number | null, output: number | null, cost: number | null): Usage => ({
    input_tokens: input, output_tokens: output, cached_input_tokens: null, cost_usd: cost, context_used: 5, context_window: 10,
  });

  it("adds up, and leaves unknown what nobody reported", () => {
    expect(sumUsage([])).toBeNull();
    expect(sumUsage([null, undefined])).toBeNull();
    expect(sumUsage([u(100, 10, 0.5), null, u(50, null, 0.25)])).toEqual({
      input_tokens: 150, output_tokens: 10, cached_input_tokens: null, cost_usd: 0.75, context_used: null, context_window: null,
    });
    expect(sumUsage([u(null, null, null)])?.cost_usd).toBeNull();
  });

  it("counts the turns that began during a call, with a little slack", () => {
    const turn = (id: string, started_at: number) => ({ id, started_at }) as never;
    const turns = [turn("early", 1000), turn("in", 10_500), turn("late", 40_000)];
    expect(turnsWithin(turns, 10_000, 20_000).map((t) => t.id)).toEqual(["in"]);
    expect(turnsWithin(turns, 10_000, null).map((t) => t.id)).toEqual(["in", "late"]);
  });
});
