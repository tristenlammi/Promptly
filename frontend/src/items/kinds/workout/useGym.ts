import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

import { startFrom, stopTimer } from "@/clock/start";
import { useClock } from "@/clock/store";
import type { ItemHandle } from "@/items/useItem";

import { keep, kept, missing, putBack, workoutOf } from "./live";
import { isoWithOffset } from "./science";
import type { Settings, Workout, WorkoutData } from "./types";

/**
 * The live workout is on this phone in the same breath as the tap (./live),
 * besides the outbox that sends it. Coming back, what the file doesn't know
 * yet is put back: after a call, a closed app, an hour with no signal.
 */
export function useKept(item: ItemHandle<WorkoutData>): void {
  const { fileId, data, status, canEdit, update } = item;
  const first = useRef(kept(fileId));
  const live = useRef<string | null>(null);
  useEffect(() => {
    const k = first.current;
    first.current = null;
    if (k && canEdit && missing(data, k)) update((d) => putBack(d, k));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    if (!canEdit || first.current) return;
    if (data.active) live.current = data.active.id;
    const w = live.current ? workoutOf(data, live.current) : null;
    if (status === "saved" || !w) keep(fileId, null);
    else keep(fileId, { workout: w, finished: data.active?.id !== w.id });
  }, [canEdit, data, fileId, status]);
}

const from = (id: string) => `workout:${id}`;

/** The rest between two sets, in Promptly's Clock: a buzz and one short sound,
 *  also with the screen off where the phone's app does it. */
export function startRest(w: Workout, s: Settings, seconds: number, then: string): void {
  stopRest(w.id);
  if (seconds > 0 && (s.sound || s.vibrate)) startFrom(from(w.id), seconds * 1000, then, { soft: true });
}

export function stopRest(id: string): void {
  for (const t of useClock.getState().timers) if (t.from === from(id)) stopTimer(t.id);
}

export const restUntil = (seconds: number) => ({ until: new Date(Date.now() + seconds * 1000).toISOString(), seconds });
export const nowISO = () => isoWithOffset(new Date());

/** Changes that workout, wherever it is by now. */
export function useChange(item: ItemHandle<WorkoutData>, id: string | undefined) {
  const { update } = item;
  return useCallback(
    (fn: (w: Workout, d: WorkoutData) => void) =>
      update((d) => {
        const w = id ? workoutOf(d, id) : null;
        if (w) fn(w, d);
      }),
    [id, update],
  );
}
