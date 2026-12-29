/** The time, for what shows it. One tick for the whole page, on the second,
 *  and none while the page is hidden. */
import { useSyncExternalStore } from "react";

const heard = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let now = Date.now();

function tick() {
  clearTimeout(timer);
  now = Date.now();
  for (const f of heard) f();
  if (heard.size && document.visibilityState === "visible") timer = setTimeout(tick, 1000 - (Date.now() % 1000));
}

function listen(f: () => void) {
  heard.add(f);
  if (heard.size === 1) {
    document.addEventListener("visibilitychange", tick);
    tick();
  }
  return () => {
    heard.delete(f);
    if (heard.size) return;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", tick);
  };
}

/** Changes every second. */
export const useSecond = () => useSyncExternalStore(listen, () => now, () => now);
/** Changes every minute. */
export const useMinute = () => useSyncExternalStore(listen, () => now - (now % 60_000), () => now);
