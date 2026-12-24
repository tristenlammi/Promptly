import { useShallow } from "zustand/react/shallow";
import { useThreadDetailStore } from "@/stores";
import type { Item } from "@/protocol";

/** True for an approval or a question still waiting for the person. */
export function isOpenRequest(item: Item): boolean {
  if (item.status !== "in_progress") return false;
  if (item.kind.type === "approval") return item.kind.decision == null;
  if (item.kind.type === "question") return item.kind.answers == null;
  return false;
}

/**
 * A question asked without stopping (the engine's `ASKED`): it stays open after the turn, and
 * the person may leave the choice to the agent.
 */
export const isKept = (requestId: string) => requestId.startsWith("ask:");

/** The same of several threads at once, the one that has waited longest first. */
export function useOpenRequestsOf(threadIds: readonly string[]): Item[] {
  return useThreadDetailStore(
    useShallow((s) => {
      const out: Item[] = [];
      for (const threadId of threadIds) {
        const d = s.details[threadId]?.data;
        if (!d) continue;
        for (const id of d.itemIds) {
          const it = d.items[id];
          if (it && isOpenRequest(it)) out.push(it);
        }
      }
      return out.sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
    }),
  );
}

/** The approvals and questions of a thread that are waiting for the person, in order. */
export function useOpenRequests(threadId: string): Item[] {
  return useThreadDetailStore(
    useShallow((s) => {
      const d = s.details[threadId]?.data;
      const out: Item[] = [];
      if (!d) return out;
      for (const id of d.itemIds) {
        const it = d.items[id];
        if (it && isOpenRequest(it)) out.push(it);
      }
      return out;
    }),
  );
}
