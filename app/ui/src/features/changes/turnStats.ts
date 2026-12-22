import { useEffect, useState } from "react";
import { call } from "@/lib/engine";
import type { Item, Turn } from "@/protocol";
import { useThreadDetailStore } from "@/stores";

/** A turn's totals: files changed, lines added and removed. */
export interface TurnStats {
  files: number;
  added: number;
  removed: number;
}

/** Totals of finished turns never change (two saved points), so they are kept. Bounded. */
const cache = new Map<string, TurnStats>();
const MAX_CACHE = 500;

function remember(key: string, s: TurnStats) {
  cache.set(key, s);
  if (cache.size > MAX_CACHE) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
}

/** The totals of each turn, fetched (summary only) while `enabled`, for the scope picker. */
export function useTurnStats(threadId: string, turns: Turn[], enabled: boolean): Record<string, TurnStats | undefined> {
  const [stats, setStats] = useState<Record<string, TurnStats | undefined>>({});
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const known: Record<string, TurnStats> = {};
    const todo: Turn[] = [];
    for (const t of turns) {
      if (!t.checkpoint_before) continue;
      const key = t.checkpoint_after ? `${t.checkpoint_before}>${t.checkpoint_after}` : null;
      const hit = key ? cache.get(key) : undefined;
      if (hit) known[t.id] = hit;
      else todo.push(t);
    }
    setStats((s) => ({ ...s, ...known }));
    void (async () => {
      for (const t of todo) {
        if (cancelled) return;
        try {
          const res = await call("checkpoints.diff", {
            thread_id: threadId,
            from: { kind: "checkpoint", id: t.checkpoint_before! },
            to: t.checkpoint_after ? { kind: "checkpoint", id: t.checkpoint_after } : { kind: "working" },
            path: null,
            summary_only: true,
          });
          const s: TurnStats = {
            files: res.files.length,
            added: res.files.reduce((n, f) => n + f.added, 0),
            removed: res.files.reduce((n, f) => n + f.removed, 0),
          };
          if (t.checkpoint_after) remember(`${t.checkpoint_before}>${t.checkpoint_after}`, s);
          if (!cancelled) setStats((x) => ({ ...x, [t.id]: s }));
        } catch {
          // A turn whose saved point is gone shows without totals.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [threadId, turns, enabled]);
  return stats;
}

/** The first words of what the person wrote to start a turn. */
export function turnPrompt(threadId: string, turnId: string, maxChars = 80): string {
  const d = useThreadDetailStore.getState().details[threadId]?.data;
  if (!d) return "";
  for (const id of d.itemIds) {
    const it: Item | undefined = d.items[id];
    if (!it || it.turn_id !== turnId || it.kind.type !== "user_message") continue;
    const text = it.kind.parts
      .map((p) => (p.type === "text" ? p.text : p.type === "mention" ? `@${p.path}` : ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
  }
  return "";
}
