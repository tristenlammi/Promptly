import { describe, expect, it } from "vitest";
import type { ConversationUsage, PlanStep, Thread } from "@/protocol";
import { addUp, stepUsage, usedText } from "./projectUsage";

const used = (thread_id: string, cost_usd: number, patch: Partial<ConversationUsage> = {}): ConversationUsage => ({
  thread_id,
  title: thread_id,
  used_for: "helper",
  reviews: null,
  provider_id: "claude",
  model: null,
  turns: 1,
  told: 1,
  input_tokens: 1000,
  cached_input_tokens: 0,
  output_tokens: 500,
  cost_usd,
  ...patch,
});
const step = (title: string): PlanStep => ({ title, helper: "ada", effort: null, after: [], detail: null });
const run = (id: string, title: string, plan: { item_id: string; step: number } | null, of = "main") =>
  ({ id, title: `ada: ${title}`, helper: { of, name: "ada", task: "t", review: "none", in_review: false, plan } }) as unknown as Thread;

describe("what a plan's steps used", () => {
  it("counts a step's runs and the reviews of them, by the step they were handed out for", () => {
    const threads = [
      run("a", "Something else", { item_id: "p", step: 1 }),
      // From before runs said which step they are for.
      run("b", "Due dates", null),
      run("c", "Due dates", { item_id: "older", step: 2 }),
      run("d", "Due dates", null, "another chat"),
    ];
    const got = stepUsage({ itemId: "p", threadId: "main", steps: [step("Task list"), step("Due dates"), step("Search")] }, threads, [
      used("a", 1),
      used("r", 0.5, { used_for: "review", reviews: "a" }),
      used("b", 2),
      used("c", 4),
      used("d", 8),
    ]);
    expect(got.map((u) => u.cost)).toEqual([1.5, 2, 0]);
    expect(got.map((u) => u.turns)).toEqual([2, 1, 0]);
  });

  it("is said in dollars, else in tokens, else not at all", () => {
    expect(usedText(addUp([used("a", 1.234)]))).toBe("$1.23");
    expect(usedText(addUp([used("a", 0)]))).toBe("1.5k tokens");
    expect(usedText(addUp([used("a", 0, { told: 0 })]))).toBeNull();
  });
});
