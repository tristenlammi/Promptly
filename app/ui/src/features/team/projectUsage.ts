import { useEffect, useState } from "react";
import { helperTask } from "@/features/sidebar/model";
import { call } from "@/lib/engine";
import { compactNumber, usd } from "@/lib/format";
import type { ConversationUsage, PlanStep, Thread } from "@/protocol";
import { useThreadsStore } from "@/stores";

/** What several conversations used together. */
export interface Used {
  cost: number;
  tokens: number;
  /** Turns, and how many of them the agent gave figures for. */
  turns: number;
  told: number;
}

export function addUp(all: readonly ConversationUsage[]): Used {
  const out: Used = { cost: 0, tokens: 0, turns: 0, told: 0 };
  for (const c of all) {
    out.cost += c.cost_usd;
    out.tokens += c.input_tokens + c.output_tokens;
    out.turns += c.turns;
    out.told += c.told;
  }
  return out;
}

/** "$1.20"; for an agent that gives no price, "120k tokens"; null when it says nothing. */
export function usedText(u: Used): string | null {
  if (u.cost > 0) return usd(u.cost);
  if (u.told > 0 && u.tokens > 0) return `${compactNumber(u.tokens)} tokens`;
  return null;
}

/**
 * What each step of a plan used: the runs it was handed to, and the reviews of their work.
 * A run says which step it is for; one from before runs did is known by the step's title.
 */
export function stepUsage(plan: { itemId: string; threadId: string; steps: readonly PlanStep[] }, threads: Iterable<Thread>, used: readonly ConversationUsage[]): Used[] {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const runs = [...threads].filter((t) => t.helper?.of === plan.threadId && t.helper.name !== "reviewer");
  return plan.steps.map((step, i) => {
    const mine = new Set(runs.filter((t) => (t.helper!.plan ? t.helper!.plan.item_id === plan.itemId && t.helper!.plan.step === i + 1 : same(helperTask(t), step.title))).map((t) => t.id));
    return addUp(used.filter((c) => mine.has(c.thread_id) || (c.reviews != null && mine.has(c.reviews))));
  });
}

/** What each conversation of a project used; asked again when one of them starts or ends work. Null until known. */
export function useProjectUsage(projectId: string | null | undefined, since: number | null = null): ConversationUsage[] | null {
  const [got, setGot] = useState<{ of: string; list: ConversationUsage[] } | null>(null);
  const working = useThreadsStore((s) =>
    Object.values(s.byId)
      .filter((t) => t.project_id === projectId && (t.status === "running" || t.status === "needs_you"))
      .map((t) => t.id)
      .sort()
      .join(),
  );
  const of = `${projectId}:${since}`;
  useEffect(() => {
    if (!projectId) return;
    let here = true;
    call("projects.usage", { project_id: projectId, since }).then(
      (r) => here && setGot({ of, list: r.conversations }),
      // Left as it was: these figures are for information.
      () => {},
    );
    return () => {
      here = false;
    };
  }, [projectId, since, of, working]);
  return got?.of === of ? got.list : null;
}
