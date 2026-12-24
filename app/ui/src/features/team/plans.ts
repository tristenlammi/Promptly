import { create } from "zustand";
import { toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { PlansMode, PlanStep } from "@/protocol";
import { useProjectsStore, useThreadDetailStore } from "@/stores";
import { withoutBlank } from "./planSteps";

/** Whether the orchestrator's plans start by themselves or wait for the person: a project's own choice. */
export const PLANS_INFO: Record<PlansMode, { label: string; line: string }> = {
  hands_off: { label: "Hands-off", line: "The orchestrator picks who does what and starts. It asks only about what you alone can decide." },
  fine_tune: { label: "Fine-tune", line: "Shows you each plan first. Change models, effort and order, then press Start." },
};
export const PLANS_ORDER: PlansMode[] = ["hands_off", "fine_tune"];

/** What the person changed in a plan that waits, by its item: kept while its card is scrolled away. */
const useDrafts = create<Record<string, { from: string; steps: PlanStep[] }>>(() => ({}));

/** Forgets every change (tests). */
export const resetPlanDrafts = () => useDrafts.setState({}, true);

const draftOf = (drafts: Record<string, { from: string; steps: PlanStep[] }>, itemId: string, proposed: PlanStep[]) => {
  const d = drafts[itemId];
  return d && d.from === JSON.stringify(proposed) ? d.steps : proposed;
};

/** A waiting plan's steps as the person has them now, and a way to change them. The agent sending it anew starts over. */
export function usePlanDraft(itemId: string, proposed: PlanStep[]): [PlanStep[], (next: PlanStep[]) => void] {
  const steps = useDrafts((s) => draftOf(s, itemId, proposed));
  return [steps, (next) => useDrafts.setState({ [itemId]: { from: JSON.stringify(proposed), steps: next } })];
}

/** The thread's latest team plan, while it still waits for an answer. */
function proposedPlan(threadId: string, state = useThreadDetailStore.getState()): { id: string; steps: PlanStep[] } | null {
  const d = state.details[threadId]?.data;
  if (!d) return null;
  for (let i = d.itemIds.length - 1; i >= 0; i--) {
    const it = d.items[d.itemIds[i]!];
    if (it?.kind.type === "team_plan") return it.kind.state.state === "proposed" ? { id: it.id, steps: it.kind.steps } : null;
  }
  return null;
}

/** The id of the thread's latest plan, when it has stopped at the person's limit for one plan. */
export function usePausedPlan(threadId: string): string | null {
  return useThreadDetailStore((s) => {
    const d = s.details[threadId]?.data;
    if (!d) return null;
    for (let i = d.itemIds.length - 1; i >= 0; i--) {
      const it = d.items[d.itemIds[i]!];
      if (it?.kind.type === "team_plan") return it.kind.state.state === "started" && it.kind.limit?.paused ? it.id : null;
    }
    return null;
  });
}

/** The id of the plan that still waits for an answer. */
export function useProposedPlan(threadId: string): string | null {
  return useThreadDetailStore((s) => proposedPlan(threadId, s)?.id ?? null);
}

/**
 * Changes how the project's plans go ahead. Turned to Hands-off in a chat where a plan waits,
 * that plan starts too, with the person's changes to it.
 */
export async function setPlansMode(projectId: string, plans: PlansMode, threadId: string): Promise<void> {
  try {
    const updated = await call("projects.plans", { project_id: projectId, plans });
    useProjectsStore.setState((s) => ({ projects: s.projects.map((p) => (p.id === updated.id ? updated : p)) }));
  } catch (e) {
    toast.error("Couldn't change how plans start", { description: errorMessage(e) });
    return;
  }
  const waiting = plans === "hands_off" ? proposedPlan(threadId) : null;
  if (!waiting) return;
  try {
    const steps = withoutBlank(draftOf(useDrafts.getState(), waiting.id, waiting.steps));
    await call("team.plan_answer", { thread_id: threadId, item_id: waiting.id, answer: { kind: "start", steps } });
  } catch (e) {
    toast.error("The waiting plan couldn't start", { description: errorMessage(e) });
  }
}
