import { useEffect } from "react";

/** Keeps the screen on while ``active``, where the browser can. It lets go when
 *  the page is hidden, so it is asked for again on coming back. */
export function useWakeLock(active = true): void {
  useEffect(() => {
    type Lock = { release: () => Promise<void> };
    const wake = (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<Lock> } }).wakeLock;
    if (!active || !wake) return;
    let lock: Lock | null = null;
    let live = true;
    const get = () => {
      if (document.visibilityState !== "visible") return;
      wake.request("screen").then(
        (l) => {
          if (live) lock = l;
          else void l.release();
        },
        () => undefined, // (saving the battery)
      );
    };
    get();
    document.addEventListener("visibilitychange", get);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", get);
      void lock?.release().catch(() => undefined);
    };
  }, [active]);
}
