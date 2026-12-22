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
