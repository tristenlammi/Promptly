import type { LucideIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { create } from "zustand";

/** Something to press under an answer. */
export interface AnswerAct {
  label: string;
  icon: LucideIcon;
  run: () => void;
}

type ActsOf = (answer: string) => AnswerAct[];

export const usePageActs = create<{ of: ActsOf | null }>(() => ({ of: null }));

/**
 * What the open page can do with an answer about it: show it, keep it. The
 * page works that out itself, from the words of the answer, and does it itself
 * when it's pressed, so nothing here goes to the server or to a model.
 */
export function useAnswerActs(of: ActsOf | null): void {
  const now = useRef(of);
  now.current = of;
  const on = of !== null;
  useEffect(() => {
    if (!on) return;
    const mine: ActsOf = (answer) => now.current?.(answer) ?? [];
    usePageActs.setState({ of: mine });
    return () => usePageActs.setState((s) => (s.of === mine ? { of: null } : s));
  }, [on]);
}
