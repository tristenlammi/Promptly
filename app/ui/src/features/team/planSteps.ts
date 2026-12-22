import type { Effort, PlanStep } from "@/protocol";

/**
 * Editing a team plan's steps. Pure.
 *
 * A step says which steps it waits for by their numbers (counted from 1), so every change of
 * order has to renumber those, and none may be left waiting for a step that is gone or that
 * now comes after it.
 */

export const EFFORTS: readonly Effort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * The steps in a new order: `order[i]` is the old place (from 0) of the step now at place
 * `i`. Steps left out of `order` are removed. What each step waits for is renumbered; a
 * step it can no longer wait for (removed, or not before it any more) is dropped from the list.
 */
export function reorderSteps(steps: readonly PlanStep[], order: readonly number[]): PlanStep[] {
  // Old number (from 1) to new number (from 1).
  const renumbered = new Map<number, number>();
  order.forEach((old, i) => renumbered.set(old + 1, i + 1));
  const out: PlanStep[] = [];
  order.forEach((old, i) => {
    const step = steps[old];
    if (!step) return;
    const after = [...new Set(step.after.map((n) => renumbered.get(n)))]
      .filter((n): n is number => n !== undefined && n < i + 1)
      .sort((a, b) => a - b);
    out.push({ ...step, after });
  });
  return out;
}

/** Moves the step at `from` to `to` (places from 0). The same list when that is no move. */
export function moveStep(steps: readonly PlanStep[], from: number, to: number): PlanStep[] {
  if (from === to || from < 0 || to < 0 || from >= steps.length || to >= steps.length) return [...steps];
  const order = steps.map((_, i) => i);
  order.splice(to, 0, ...order.splice(from, 1));
  return reorderSteps(steps, order);
}

/** Takes the step at `index` (from 0) out; nothing waits for it afterwards. */
export function removeStep(steps: readonly PlanStep[], index: number): PlanStep[] {
  return reorderSteps(
    steps,
    steps.map((_, i) => i).filter((i) => i !== index),
  );
}

/** A blank step at the end, for `helper`, waiting for nothing. */
export function addStep(steps: readonly PlanStep[], helper: string): PlanStep[] {
  return [...steps, { title: "", helper, effort: null, after: [], detail: null }];
}

/** Changes one step. Its `after` is not for this: use {@link moveStep} and {@link removeStep}. */
export function patchStep(steps: readonly PlanStep[], index: number, patch: Partial<Pick<PlanStep, "title" | "helper" | "effort">>): PlanStep[] {
  return steps.map((s, i) => (i === index ? { ...s, ...patch } : s));
}

/** The steps without the ones that have no title (a step added and left blank). */
export function withoutBlank(steps: readonly PlanStep[]): PlanStep[] {
  return reorderSteps(
    steps,
    steps.map((_, i) => i).filter((i) => steps[i]!.title.trim() !== ""),
  ).map((s) => ({ ...s, title: s.title.trim() }));
}

/**
 * The most steps that can be at work side by side at any moment: steps are grouped by how
 * far along they come (a step comes one stage after the latest step it waits for), and the
 * largest group is the answer. Three steps in a row give 1; one step then two that both wait
 * for it give 2.
 */
export function runTogether(steps: readonly PlanStep[]): number {
  const stage: number[] = [];
  const sizes = new Map<number, number>();
  steps.forEach((s, i) => {
    const before = s.after.filter((n) => n >= 1 && n <= i).map((n) => stage[n - 1] ?? 0);
    stage[i] = before.length ? Math.max(...before) + 1 : 0;
    sizes.set(stage[i]!, (sizes.get(stage[i]!) ?? 0) + 1);
  });
  return Math.max(0, ...sizes.values());
}

/** "after 1", "after 1 and 3", "after 1, 2 and 3"; null when it waits for nothing. */
export function afterLabel(after: readonly number[]): string | null {
  if (after.length === 0) return null;
  const n = after.map(String);
  return `after ${n.length === 1 ? n[0] : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`}`;
}

/** "Plan · 4 steps · up to 2 at once", or "· one at a time". */
export function planSummary(steps: readonly PlanStep[]): string {
  const together = runTogether(steps);
  const parts = ["Plan", steps.length === 1 ? "1 step" : `${steps.length} steps`];
  if (steps.length > 1) parts.push(together > 1 ? `up to ${together} at once` : "one at a time");
  return parts.join(" · ");
}
