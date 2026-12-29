/* The workout that's going on: what happens to it, set by set. Everything here
 * changes a draft and may be replayed on newer data (useItem), so ids and times
 * come from outside, and things are found by their id, never by their place:
 * another device may have finished the workout meanwhile. */
import type { Library } from "./catalog";
import { barFor, buildActive, finishActive, isCardio, isDone, isHard, loadEquipment, newSetsFor, nextLoad, rampWarmups, restFor, roundLoad, setType, warmups, type Rec, type Records, type Session } from "./science";
import type { Exercise, Prescription, SetLog, Settings, Workout, WorkoutData, WorkoutExercise } from "./types";

export type Uid = (p: string) => string;
export interface Values {
  kg?: number | null;
  reps?: number | null;
  seconds?: number | null;
  meters?: number | null;
}

/** The workout with that id: still going, or finished meanwhile. */
export const workoutOf = (d: WorkoutData, id: string): Workout | null => (d.active?.id === id ? d.active : d.workouts.find((w) => w.id === id) ?? null);
const exerciseOf = (w: Workout, weId: string) => w.exercises.find((x) => x.id === weId);

export const isWarm = (s: SetLog) => setType(s) === "warmup";
/** Sets that count and are still to do. */
export const openSets = (we: WorkoutExercise) => we.sets.filter((s) => !isWarm(s) && !isDone(s));
export const doneSets = (we: WorkoutExercise) => we.sets.filter((s) => !isWarm(s) && isDone(s));
export const openWarmups = (we: WorkoutExercise) => we.sets.filter((s) => isWarm(s) && !isDone(s));
/** Warming up is offered until the first set. */
export const toWarmUp = (we: WorkoutExercise) => !doneSets(we).length && openWarmups(we).length > 0;
export const anythingDone = (w: Workout) => w.exercises.some((we) => we.sets.some(isHard));
export const allDone = (w: Workout) => w.exercises.length > 0 && w.exercises.every((we) => !openSets(we).length);

/* ---------------------------------------------------------- where you are */

/** The exercise a set comes from next, after one in ``weId``: the other of a
 *  superset, the same one while it has sets, then the next ones around. */
export function nextAfter(w: Workout, weId: string): string | null {
  const i = w.exercises.findIndex((x) => x.id === weId);
  if (i < 0) return firstOpen(w);
  const we = w.exercises[i];
  if (we.superset) {
    const group = w.exercises.filter((x) => x.superset === we.superset);
    const at = group.indexOf(we);
    for (let k = 1; k <= group.length; k++) {
      const x = group[(at + k) % group.length];
      if (openSets(x).length) return x.id;
    }
  }
  if (openSets(we).length) return we.id;
  return nextOne(w, weId);
}

/** The next exercise with something to do, round to the start; not this one. */
export function nextOne(w: Workout, weId: string): string | null {
  const i = w.exercises.findIndex((x) => x.id === weId);
  for (let k = 1; k < w.exercises.length; k++) {
    const x = w.exercises[(i + k) % w.exercises.length];
    if (openSets(x).length) return x.id;
  }
  return null;
}

const firstOpen = (w: Workout) => w.exercises.find((x) => openSets(x).length)?.id ?? null;

/** Where a workout that is opened again goes on. */
export function whereNow(w: Workout): string | null {
  let last: { at: string; id: string } | null = null;
  for (const we of w.exercises) for (const s of we.sets) if (isDone(s) && s.at && Date.parse(s.at) >= Date.parse(last?.at ?? "1970-01-01")) last = { at: s.at, id: we.id };
  if (!last) return firstOpen(w) ?? w.exercises[0]?.id ?? null;
  const we = exerciseOf(w, last.id);
  // Only warmed up: that's the one.
  if (we && openSets(we).length && !doneSets(we).length) return we.id;
  return nextAfter(w, last.id) ?? last.id;
}

/** How long to rest after a set there. In a superset not before the round is
 *  over; and not after the last set of a planned workout. */
export function restAfter(w: Workout, weId: string, lib: Library, s: Settings): number {
  const we = exerciseOf(w, weId);
  if (!we || s.rest_timer === false) return 0;
  const next = nextAfter(w, weId);
  if (!next && !w.fly) return 0;
  if (we.superset && next && next !== weId) {
    const to = exerciseOf(w, next);
    if (to?.superset === we.superset && w.exercises.indexOf(to) > w.exercises.indexOf(we)) return 0;
  }
  return restFor(we, lib.get(we.exercise_id), s);
}

/* -------------------------------------------------------- what the dials say */

/** A light weight to begin with, where nothing is known: the empty bar, or
 *  well under what somebody like them lifts. */
export function lightStart(ex: Exercise, s: Settings): number | null {
  if (ex.log !== "weight_reps") return null;
  const eq = loadEquipment(ex, s);
  if (["barbell", "ez_bar", "trap_bar"].includes(eq)) return barFor(eq, s);
  const about = nextLoad(ex, 8, 12, undefined, s, true).kg;
  return about === null ? null : roundLoad(about * 0.7, ex, s, "down");
}

/** What the dials show for the next set. */
export function aimOf(we: WorkoutExercise, ex: Exercise, s: Settings): Required<Values> {
  const next = openSets(we)[0];
  const before = doneSets(we).at(-1);
  const kg = next?.kg ?? next?.suggest_kg ?? before?.kg ?? lightStart(ex, s);
  const cardio = isCardio(ex);
  return {
    kg: ex.log === "weight_reps" || ex.log === "assisted" ? kg ?? 0 : kg ?? null,
    reps: ex.log === "duration" || ex.log === "distance" ? null : next?.reps ?? before?.reps ?? we.rx?.reps_min ?? 8,
    seconds: ex.log === "duration" ? next?.seconds ?? before?.seconds ?? (cardio ? 1200 : 30) : ex.log === "distance" ? next?.seconds ?? before?.seconds ?? null : null,
    meters: ex.log === "distance" ? next?.meters ?? before?.meters ?? null : null,
  };
}

/** Changes the dials: the next set is what they say, kept at once. */
export function setAim(w: Workout, weId: string, v: Values, ramp?: { ex: Exercise; s: Settings }): void {
  const we = exerciseOf(w, weId);
  const next = we && openSets(we)[0];
  if (!we || !next) return;
  Object.assign(next, v);
  if (ramp && v.kg && toWarmUp(we)) rampWarmups(we.sets, v.kg, ramp.ex, ramp.s);
}

/* ------------------------------------------------------------------ sets */

/** One set done. ``set`` has the id of the one that was to do, or a new one
 *  (an extra set). Doing it twice changes nothing. */
export function logSet(w: Workout, weId: string, set: SetLog, rest?: { until: string; seconds: number } | null): void {
  const we = exerciseOf(w, weId);
  if (!we) return;
  const i = we.sets.findIndex((x) => x.id === set.id);
  if (i >= 0) {
    const { suggest_kg: _hint, ...was } = we.sets[i];
    we.sets[i] = { ...was, ...set, done: true };
  } else we.sets.push({ ...set, done: true });
  // What they just lifted is what they'd lift next.
  const next = openSets(we).find((x) => setType(x) === setType(set));
  if (next && next.kg == null && set.kg != null) next.suggest_kg = set.kg;
  w.rest_until = rest?.until ?? null;
  w.rest_total_s = rest?.seconds ?? null;
}

/** All warm-ups at once, as the line above the sets says them. */
export function warmedUp(w: Workout, weId: string, sets: SetLog[]): void {
  const we = exerciseOf(w, weId);
  if (!we || doneSets(we).length) return;
  we.sets = [...sets.map((s) => ({ ...s })), ...we.sets.filter((s) => !isWarm(s))];
}

/** The warm-ups as they should be for that weight, to show and to tick. */
export function warmupFor(we: WorkoutExercise, ex: Exercise, s: Settings, kg: number | null): { kg: number | null; reps: number }[] {
  const ramp = kg ? warmups(kg, ex, s) : [];
  return ramp.length ? ramp : kg ? [] : openWarmups(we).map((x) => ({ kg: x.kg ?? x.suggest_kg ?? null, reps: x.reps ?? 5 }));
}

/** Change one that is done, or take it back to do again. */
export function changeSet(w: Workout, weId: string, setId: string, v: Partial<SetLog>): void {
  const s = exerciseOf(w, weId)?.sets.find((x) => x.id === setId);
  if (s) Object.assign(s, v);
}

/** Takes a set out; ``keep`` leaves an open one in its place. */
export function dropSet(w: Workout, weId: string, setId: string, keep: boolean): void {
  const we = exerciseOf(w, weId);
  const i = we ? we.sets.findIndex((x) => x.id === setId) : -1;
  if (!we || i < 0) return;
  const [s] = we.sets.splice(i, 1);
  if (!keep) return;
  const at = we.sets.findIndex((x) => !isWarm(x) && !isDone(x));
  we.sets.splice(at < 0 ? we.sets.length : at, 0, { ...s, done: false, at: null });
}

/* ------------------------------------------------------------- exercises */

/** "Do it later": last in the row. */
export function later(w: Workout, weId: string): void {
  const i = w.exercises.findIndex((x) => x.id === weId);
  if (i < 0) return;
  const [we] = w.exercises.splice(i, 1);
  we.superset = null;
  w.exercises.push(we);
}

/** Another exercise instead. What was done of the first stays what it was. */
export function swapIn(w: Workout, weId: string, made: WorkoutExercise): void {
  const i = w.exercises.findIndex((x) => x.id === weId);
  if (i < 0 || w.exercises.some((x) => x.id === made.id)) return;
  const we = w.exercises[i];
  const did = we.sets.filter(isDone);
  if (did.some(isHard)) {
    we.sets = did;
    w.exercises.splice(i + 1, 0, structuredClone(made));
  } else w.exercises[i] = structuredClone(made);
}

/** An exercise to do: with so many sets, or as it was prescribed. */
export function makeExercise(ex: Exercise, hist: Session[] | undefined, s: Settings, uid: Uid, { sets, rx = null, warm, deload = false, superset = null }: { sets?: number; rx?: Prescription | null; warm?: boolean; deload?: boolean; superset?: string | null } = {}): WorkoutExercise {
  const plan = rx ?? { id: uid("x"), exercise_id: ex.id, sets: sets ?? 3, ...usual(ex, hist) };
  const wants = warm ?? (s.warmups && ex.compound && ex.log === "weight_reps");
  return { id: uid("e"), exercise_id: ex.id, sets: newSetsFor(ex, plan, hist, s, uid, { warm: wants, deload }), notes: "", superset, rest_s: null, rx: plan };
}

/** The repetitions they usually do of it, else a middling range. */
function usual(ex: Exercise, hist: Session[] | undefined): { reps_min: number; reps_max: number } {
  const last = hist?.at(-1)?.we;
  if (last?.rx?.reps_min) return { reps_min: last.rx.reps_min, reps_max: last.rx.reps_max };
  const reps = last?.sets.filter(isHard).map((x) => x.reps ?? 0).filter(Boolean) ?? [];
  if (reps.length) return { reps_min: Math.max(1, Math.min(...reps)), reps_max: Math.max(...reps) + 2 };
  return ex.compound ? { reps_min: 6, reps_max: 10 } : { reps_min: 10, reps_max: 15 };
}

/** How many sets of it last time (an exercise added on the spot). */
export const usualSets = (ex: Exercise, hist: Session[] | undefined): number => (isCardio(ex) ? 1 : Math.min(8, Math.max(1, hist?.at(-1)?.we.sets.filter(isHard).length || 3)));

/* ------------------------------------------------------- start and finish */

/** ``made`` is the workout now. One that was still open is finished if
 *  something was done in it, and else it is gone. */
export function start(d: WorkoutData, made: Workout): void {
  if (d.active && d.active.id !== made.id) finishActive(d, d.active.notes ?? "", endOf(d.active, made.started_at ?? new Date().toISOString()));
  if (!d.workouts.some((w) => w.id === made.id)) d.active = structuredClone(made);
}

export { buildActive };

/** When it ended: now, or with the last set when it was left open for long. */
export function endOf(w: Workout, now: string): string {
  let last = "";
  for (const we of w.exercises) for (const s of we.sets) if (isDone(s) && s.at && Date.parse(s.at) > Date.parse(last || "1970-01-01")) last = s.at;
  return last && Date.parse(now) - Date.parse(last) > 30 * 60_000 ? last : now;
}

/** Finishes it, if it's still going. */
export function finish(d: WorkoutData, id: string, at: string): void {
  if (d.active?.id === id) finishActive(d, d.active.notes ?? "", at);
}

/** "Not finished yet": it goes on as it was. */
export function reopen(d: WorkoutData, was: Workout): void {
  const i = d.workouts.findIndex((w) => w.id === was.id);
  if (i < 0) return;
  d.workouts.splice(i, 1);
  d.active = structuredClone(was);
  const p = was.session_id ? d.planned.find((x) => x.id === was.session_id) : null;
  if (p) {
    p.status = "planned";
    p.workout_id = null;
  }
}

/** Takes a finished workout out; its session is to do again. */
export function removeWorkout(d: WorkoutData, id: string): void {
  d.workouts = d.workouts.filter((w) => w.id !== id);
  for (const p of d.planned)
    if (p.workout_id === id) {
      p.workout_id = null;
      p.status = "planned";
    }
}

/* --------------------------------------------------------- a small moment */

/** What a set is the best of, against everything before it and the sets of
 *  now; null where it isn't, or there is nothing to compare it with. */
export function bestOf(set: SetLog, we: WorkoutExercise, ex: Exercise, rec: Records | undefined, s: Settings): string | null {
  if (!rec || !isHard(set) || set.type === "drop") return null;
  const now = doneSets(we).filter((x) => x.id !== set.id);
  const over = (r: Rec | undefined, mine: number | null | undefined, of: (x: SetLog) => number) => !!r && !!mine && mine > r.value + 1e-6 && now.every((x) => of(x) < mine - 1e-6);
  if (ex.log === "weight_reps") {
    if (set.reps && over(rec["1rm"], set.kg, (x) => x.kg ?? 0)) return "Your heaviest ever";
    const more = rec["1rm"] && set.kg != null && rec.e1rm && best1(set, s) > rec.e1rm.value + 0.1 && now.every((x) => best1(x, s) < best1(set, s) - 1e-6);
    return more ? "Your best set ever" : null;
  }
  if (ex.log === "bodyweight_reps") return !set.kg && over(rec.max_reps, set.reps, (x) => x.reps ?? 0) ? "Your most ever" : null;
  if (ex.log === "duration" && !ex.class) return over(rec.longest, set.seconds, (x) => x.seconds ?? 0) ? "Your longest ever" : null;
  if (ex.log === "distance") return over(rec.farthest, set.meters, (x) => x.meters ?? 0) ? "Your farthest ever" : null;
  return null;
}

const best1 = (x: SetLog, s: Settings): number => {
  const [kg, reps] = [x.kg ?? 0, x.reps ?? 0];
  if (!kg || !reps || reps > 20) return 0;
  return reps === 1 ? kg : s.e1rm_formula === "brzycki" ? (kg * 36) / (37 - reps) : kg * (1 + reps / 30);
};

/* ------------------------------------------------------ kept on the phone */

/*
 * What is ticked is saved through the outbox (useItem), which writes to the
 * phone a moment later. A phone that closes the app in that moment would lose
 * a set, so the live workout is also kept here, in the same breath.
 */
export interface Kept {
  workout: Workout;
  finished: boolean;
}

const KEY = "promptly.workout.live:";

export function keep(fileId: string, kept: Kept | null): void {
  try {
    if (kept) localStorage.setItem(KEY + fileId, JSON.stringify(kept));
    else localStorage.removeItem(KEY + fileId);
  } catch {
    /* no room, or not allowed: the outbox has it */
  }
}

export function kept(fileId: string): Kept | null {
  try {
    const k = JSON.parse(localStorage.getItem(KEY + fileId) ?? "null") as Kept | null;
    return k?.workout?.id && Array.isArray(k.workout.exercises) ? k : null;
  } catch {
    return null;
  }
}

/** Puts back what the file doesn't know yet. What it knows better stays. */
export function putBack(d: WorkoutData, k: Kept): void {
  const mine = structuredClone(k.workout);
  const there = workoutOf(d, mine.id);
  if (!there) {
    if (d.active && !anythingDone(mine)) return;
    if (d.active) finishActive(d, d.active.notes ?? "", endOf(d.active, mine.started_at ?? new Date().toISOString()));
    if (!d.active) d.active = mine;
  } else {
    for (const we of mine.exercises) {
      const has = exerciseOf(there, we.id);
      if (!has) {
        if (we.sets.some(isDone)) there.exercises.push(we);
        continue;
      }
      for (const s of we.sets) {
        if (!isDone(s)) continue;
        const i = has.sets.findIndex((x) => x.id === s.id);
        if (i < 0) has.sets.push(s);
        else if (!isDone(has.sets[i])) has.sets[i] = s;
      }
    }
  }
  if (k.finished) finish(d, mine.id, mine.ended_at ?? endOf(mine, mine.started_at ?? new Date().toISOString()));
}

/** Whether ``putBack`` would change anything. */
export function missing(d: WorkoutData, k: Kept): boolean {
  const there = workoutOf(d, k.workout.id);
  if (!there) return anythingDone(k.workout);
  if (k.finished && d.active?.id === k.workout.id) return true;
  return k.workout.exercises.some((we) => we.sets.some((s) => isDone(s) && !isWarm(s) && !exerciseOf(there, we.id)?.sets.some((x) => x.id === s.id && isDone(x))));
}
