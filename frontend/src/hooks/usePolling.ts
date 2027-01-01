import { useEffect, useRef } from "react";

/** Ask again every couple of seconds, while the page is open and looked at. */
export function usePolling(on: boolean, look: () => Promise<void>, every = 2500) {
  const latest = useRef(look);
  latest.current = look;
  useEffect(() => {
    if (!on) return;
    let live = true;
    let t: number;
    const go = async () => {
      if (!live) return;
      if (document.visibilityState === "visible") {
        try {
          await latest.current();
        } catch {
          /* the next one */
        }
      }
      if (live) t = window.setTimeout(() => void go(), every);
    };
    t = window.setTimeout(() => void go(), every);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [on, every]);
}
