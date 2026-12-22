import { describe, expect, it } from "vitest";
import type { PlanStep } from "@/protocol";
import { addStep, afterLabel, moveStep, patchStep, planSummary, removeStep, reorderSteps, runTogether, withoutBlank } from "./planSteps";

const step = (title: string, after: number[] = [], helper = "reader"): PlanStep => ({ title, helper, effort: null, after, detail: null });
const shape = (steps: PlanStep[]) => steps.map((s) => [s.title, s.after]);

// 1 read, 2 test, 3 change (after 1), 4 check (after 2 and 3)
const plan = [step("read"), step("test"), step("change", [1]), step("check", [2, 3])];

describe("moving a step", () => {
  it("renumbers what the others wait for", () => {
    // "test" goes first: "read" is now 2, so "change" waits for 2.
    expect(shape(moveStep(plan, 1, 0))).toEqual([
      ["test", []],
      ["read", []],
      ["change", [2]],
      ["check", [1, 3]],
    ]);
  });

  it("drops a wait for a step that now comes later", () => {
    // "change" goes before "read", which it waited for.
    expect(shape(moveStep(plan, 2, 0))).toEqual([
      ["change", []],
      ["read", []],
      ["test", []],
      ["check", [1, 3]],
    ]);
    // "check" goes to the top: it can wait for nothing there.
    expect(shape(moveStep(plan, 3, 0))).toEqual([
      ["check", []],
      ["read", []],
      ["test", []],
      ["change", [2]],
    ]);
  });

  it("keeps only the waits that still point backwards when a step moves down past one that waits for it", () => {
    // "read" goes last: "change" waited for it and no longer can.
    expect(shape(moveStep(plan, 0, 3))).toEqual([
      ["test", []],
      ["change", []],
      ["check", [1, 2]],
      ["read", []],
    ]);
  });

  it("never leaves a step waiting for itself or a later one, wherever a step goes", () => {
    for (let from = 0; from < plan.length; from++)
      for (let to = 0; to < plan.length; to++) {
        const moved = moveStep(plan, from, to);
        expect(moved.map((s) => s.title).sort()).toEqual(["change", "check", "read", "test"]);
        moved.forEach((s, i) => {
          for (const n of s.after) expect(n).toBeLessThan(i + 1);
          for (const n of s.after) expect(n).toBeGreaterThan(0);
        });
      }
  });

  it("is no change for the same place or a place that is not there", () => {
    expect(moveStep(plan, 1, 1)).toEqual(plan);
    expect(moveStep(plan, 0, -1)).toEqual(plan);
    expect(moveStep(plan, 3, 4)).toEqual(plan);
  });

  it("does not change the list it was given", () => {
    const before = structuredClone(plan);
    moveStep(plan, 3, 0);
    removeStep(plan, 0);
    expect(plan).toEqual(before);
  });
});

describe("removing a step", () => {
  it("drops the waits for it and renumbers the rest", () => {
    expect(shape(removeStep(plan, 0))).toEqual([
      ["test", []],
      ["change", []],
      ["check", [1, 2]],
    ]);
    expect(shape(removeStep(plan, 2))).toEqual([
      ["read", []],
      ["test", []],
      ["check", [2]],
    ]);
  });
});

describe("the rest", () => {
  it("adds a blank step for a helper, waiting for nothing", () => {
    expect(addStep(plan, "writer").at(-1)).toEqual({ title: "", helper: "writer", effort: null, after: [], detail: null });
  });

  it("changes a step's title, helper and effort and nothing else", () => {
    const next = patchStep(plan, 2, { title: "edit", helper: "writer", effort: "high" });
    expect(next[2]).toEqual({ ...plan[2], title: "edit", helper: "writer", effort: "high" });
    expect(next[3]).toBe(plan[3]);
  });

  it("leaves blank steps out, with the waits put right, and trims titles", () => {
    const steps = [step(" read "), step("  "), step("change", [1, 2])];
    expect(shape(withoutBlank(steps))).toEqual([
      ["read", []],
      ["change", [1]],
    ]);
  });

  it("puts duplicate and unknown waits right", () => {
    expect(shape(reorderSteps([step("a"), step("b", [1, 1, 7, 0])], [0, 1]))).toEqual([
      ["a", []],
      ["b", [1]],
    ]);
  });

  it("says what a step waits for and sums the plan up", () => {
    expect(afterLabel([])).toBeNull();
    expect(afterLabel([1])).toBe("after 1");
    expect(afterLabel([1, 3])).toBe("after 1 and 3");
    expect(afterLabel([1, 2, 3])).toBe("after 1, 2 and 3");
    expect(runTogether(plan)).toBe(2);
    expect(planSummary(plan)).toBe("Plan · 4 steps · up to 2 at once");
    expect(planSummary([step("only")])).toBe("Plan · 1 step");
  });
});

describe("how many steps can be at work at once", () => {
  const s = (after: number[]) => ({ title: "x", helper: "h", effort: null, after, detail: null });
  it("counts the largest group that waits for the same things, not the steps that wait for nothing", () => {
    // One step, then two that both wait for it, then one that joins them.
    expect(runTogether([s([]), s([1]), s([1]), s([2, 3])])).toBe(2);
    expect(planSummary([s([]), s([1]), s([1]), s([2, 3])])).toBe("Plan · 4 steps · up to 2 at once");
    // A chain is one at a time.
    expect(planSummary([s([]), s([1]), s([2])])).toBe("Plan · 3 steps · one at a time");
    expect(runTogether([s([]), s([]), s([])])).toBe(3);
  });
});
