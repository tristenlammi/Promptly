/**
 * Start a timer from anywhere in Promptly: a recipe's step, a study session.
 * It's a timer like any other: in the Clock, on the person's phones, ringing
 * on whatever page is open (``Ringer.tsx``).
 *
 *   const t = startFrom(`recipe:${id}`, 25 * 60_000, "Lasagne");
 *   const mine = useTimersFrom(`recipe:${id}`);   // to show them there too
 *   useSecond();                                  // …and count down
 *
 * A rest between sets is "soft": a buzz and one short sound that follow the
 * phone's silent setting, and nothing to stop.
 *
 *   startFrom(`workout:${id}`, 90_000, "Then bench press", { soft: true });
 *
 * Call it from a press: a browser lets a page make a sound later only then.
 */
import { useMemo } from "react";

import { getReady } from "./sound";
import { handOver } from "./softly";
import { stopTimer as stop, startTimer, useClock, type Timer } from "./store";

export { useSecond } from "./now";
export { addTime, isOver, leftOf, pause, resume, type Timer } from "./store";
export { counted, length, short } from "./words";

export function startFrom(from: string, ms: number, label: string, how: { soft?: boolean } = {}): Timer {
  getReady();
  const t = startTimer(ms, label, { from, ...(how.soft ? { soft: true } : {}) });
  if (how.soft) handOver(t, ms);
  return t;
}

export function stopTimer(id: string) {
  const t = useClock.getState().timers.find((x) => x.id === id);
  stop(id);
  if (t?.soft) handOver(t, 0);
}

/** The ones this browser started from there, in order. */
export function useTimersFrom(from: string): Timer[] {
  const timers = useClock((s) => s.timers);
  return useMemo(() => timers.filter((t) => t.from === from), [timers, from]);
}
