import { useEffect, useState } from "react";
import { create } from "zustand";

/** How much of the window something beside the page takes (the Ask panel). */
export const useBesidePage = create<{ width: number }>(() => ({ width: 0 }));

/**
 * Reactive viewport-width media query.
 *
 * Returns true while the viewport is at or below ``breakpoint`` pixels
 * wide. Updates live as the viewport resizes (or the device rotates), so
 * components using this hook re-render when crossing the threshold.
 *
 * What is drawn differently on a phone (the bar instead of the dock, one of
 * list and detail at a time) asks this.
 *
 * A breakpoint above a phone's asks how much room the *page* has: what lies
 * beside it (the Ask panel) counts off, so a page folds its own side column
 * in as it would in a narrower window. Phone or not never changes by it.
 *
 * Default breakpoint matches Tailwind's ``md`` so the cutoff lines up
 * with the rest of the design system.
 */
export function useIsMobile(limit = 768): boolean {
  const beside = useBesidePage((s) => s.width);
  const breakpoint = limit > 768 ? limit + beside : limit;
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia(`(max-width: ${breakpoint}px)`).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia(`(max-width: ${breakpoint}px)`);
    const handler = (e: MediaQueryListEvent) => setMatches(e.matches);
    // Sync once in case the viewport changed between render and effect.
    setMatches(mq.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [breakpoint]);

  return matches;
}
