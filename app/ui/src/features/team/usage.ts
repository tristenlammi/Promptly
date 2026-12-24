import type { Thread, Turn, Usage } from "@/protocol";
import { useEffect } from "react";
import { loadThreadDetail, useThreadDetailStore, useThreadsStore } from "@/stores";

/** What several turns used, added up. A figure no turn reported stays unknown. */
export function sumUsage(all: (Usage | null | undefined)[]): Usage | null {
  const add = (a: number | null | undefined, b: number | null | undefined) => (a == null && b == null ? null : (a ?? 0) + (b ?? 0));
  let out: Usage | null = null;
  for (const u of all) {
    if (!u) continue;
    const so: Usage | null = out as Usage | null;
    out = {
      input_tokens: add(so?.input_tokens, u.input_tokens),
      output_tokens: add(so?.output_tokens, u.output_tokens),
      cached_input_tokens: add(so?.cached_input_tokens, u.cached_input_tokens),
      cost_usd: add(so?.cost_usd, u.cost_usd),
      context_used: null,
      context_window: null,
    };
  }
  return out;
}

/** The turns of a helper's run that began in a stretch of time (a tool call's, a turn's). */
export function turnsWithin(turns: Turn[], from: number, to: number | null | undefined): Turn[] {
  // A helper's turn starts a moment after the call that asked for it.
  return turns.filter((t) => t.started_at >= from - 2000 && t.started_at <= (to ?? Infinity) + 2000);
}

/** The ids of the helper runs of a thread, oldest first, as one string (stable for a selector). */
function runIdsOf(byId: Record<string, Thread>, threadId: string): string {
  return Object.values(byId)
    .filter((t) => t.helper?.of === threadId)
    .sort((a, b) => a.created_at - b.created_at)
    .map((t) => t.id)
    .join("\n");
}

/** The helper runs of a thread, oldest first. */
export function useHelperRunIds(threadId: string | null | undefined): string[] {
  const ids = useThreadsStore((s) => (threadId ? runIdsOf(s.byId, threadId) : ""));
  return ids ? ids.split("\n") : [];
}

/**
 * What a thread's helpers used in a stretch of time, added up, and how many of their turns
 * that was. The runs that were about in that time are loaded for it.
 */
export function useHelpersUsage(threadId: string, from: number, to: number | null | undefined, only?: string): { usage: Usage | null; turns: number } {
  const ids = useHelperRunIds(only ? null : threadId);
  const key = only ?? ids.join("\n");
  // The runs that may have worked in this stretch and are not here yet.
  const missing = useThreadsStore((s) =>
    key
      .split("\n")
      .filter((id) => s.byId[id] && s.byId[id].created_at <= (to ?? Infinity) + 2000 && s.byId[id].updated_at >= from)
      .join("\n"),
  );
  useEffect(() => {
    for (const id of missing ? missing.split("\n") : []) {
      const status = useThreadDetailStore.getState().details[id]?.status ?? "idle";
      if (status === "idle") void loadThreadDetail(id);
    }
  }, [missing]);
  const packed = useThreadDetailStore((s) => {
    const found: Usage[] = [];
    let n = 0;
    for (const id of key ? key.split("\n") : []) {
      const d = s.details[id]?.data;
      if (!d) continue;
      for (const t of turnsWithin(Object.values(d.turns), from, to)) {
        n++;
        if (t.usage) found.push(t.usage);
      }
    }
    const u = sumUsage(found);
    return `${n}|${u?.input_tokens ?? ""}|${u?.output_tokens ?? ""}|${u?.cached_input_tokens ?? ""}|${u?.cost_usd ?? ""}`;
  });
  const [n, i, o, c, cost] = packed.split("|");
  const num = (v: string | undefined) => (v ? Number(v) : null);
  const any = [i, o, c, cost].some((v) => v);
  return {
    turns: Number(n),
    usage: any ? { input_tokens: num(i), output_tokens: num(o), cached_input_tokens: num(c), cost_usd: num(cost), context_used: null, context_window: null } : null,
  };
}
