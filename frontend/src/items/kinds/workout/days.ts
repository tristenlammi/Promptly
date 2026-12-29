import type { ItemHandle } from "@/items/useItem";
import { addDays, todayISO, uid } from "@/items/ui";

import type { Ctx } from "./ctx";
import { fit, minutesToday } from "./fit";
import { buildActive, start } from "./live";
import { isActivity } from "./say";
import { weekStartOf } from "./science";
import type { PlannedSession, Prescription, Routine, WorkoutData } from "./types";
import { nowISO } from "./useGym";

/** What a day is about, on Today. */
export interface Now {
  today: string;
  /** Still to do today. */
  session: PlannedSession | null;
  /** From the last days, and not done. */
  open: PlannedSession | null;
  next: PlannedSession[];
}

export function now(data: WorkoutData): Now {
  const today = todayISO();
  const planned = data.planned.filter((p) => p.status === "planned");
  return {
    today,
    session: planned.find((p) => p.date === today) ?? null,
    open: [...planned].reverse().find((p) => p.date < today && p.date >= addDays(today, -6)) ?? null,
    next: planned.filter((p) => p.date > today).slice(0, 3),
  };
}

export const weekOf = (day: string, data: WorkoutData) => {
  const from = weekStartOf(day, data.settings);
  return Array.from({ length: 7 }, (_, i) => addDays(from, i));
};

/** Into the gym with a planned session or one of theirs, fitted to where they
 *  are and how long there is. Works without a connection. */
export function begin(item: ItemHandle<WorkoutData>, ctx: Ctx, what: { session?: PlannedSession | null; routine?: Routine | null }): void {
  const { session, routine } = what;
  const rxs: Prescription[] = session?.exercises ?? routine?.exercises ?? [];
  const fitted = fit(item.data, ctx.lib, rxs, minutesToday(item.data, todayISO())).exercises;
  const made = buildActive(item.data, ctx.lib, ctx.hist, uid, {
    name: session?.name ?? routine?.name ?? "Workout",
    rxs: fitted,
    sessionId: session?.id,
    programId: session?.program_id,
    deload: !!session?.deload,
    startedAt: nowISO(),
  });
  item.update((d) => start(d, made));
}

/** Lifting, or a run or class: what a day's circle and lists tell apart. */
export const lifted = (data: WorkoutData, ctx: Ctx, day: string) => data.workouts.filter((w) => w.date === day && !isActivity(w, ctx.lib));
