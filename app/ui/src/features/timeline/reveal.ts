import { create } from "zustand";

/**
 * Bringing one item of a conversation into view from outside its timeline, which draws only
 * what is near: a question asked long ago, or the plan that waits. `n` tells one ask from the next.
 */
export const useReveal = create<{ threadId: string; itemId: string; n: number }>(() => ({ threadId: "", itemId: "", n: 0 }));

export function revealItem(threadId: string, itemId: string): void {
  useReveal.setState((s) => ({ threadId, itemId, n: s.n + 1 }));
}
