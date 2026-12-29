import { useLayoutEffect, useRef, type ComponentType } from "react";
import { create } from "zustand";

/** The one orange button of the part that is open. */
export interface Main {
  label: string;
  icon: ComponentType<{ className?: string }>;
  run: () => void;
}

/** ``null``: this part has none. ``undefined``: it didn't say. */
export const useMainAction = create<{ main: Main | null | undefined }>(() => ({ main: undefined }));

/**
 * The view that is open says what the orange button does: in the head of the
 * page on a computer, floating on a phone. The page draws it (``ItemPage``).
 *
 *   useMain(item.canEdit && { label: "Add booking", icon: Plus, run: () => setAdding(true) });
 */
export function useMain(main: Main | null | false) {
  const run = useRef(main);
  run.current = main;
  const label = main ? main.label : "";
  const icon = main ? main.icon : null;
  useLayoutEffect(() => {
    const mine = icon ? { label, icon, run: () => run.current && run.current.run() } : null;
    useMainAction.setState({ main: mine as Main | null });
    return () => {
      if (useMainAction.getState().main === mine) useMainAction.setState({ main: undefined });
    };
  }, [label, icon]);
}
