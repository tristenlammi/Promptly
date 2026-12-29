/* Fitting a session to what is there: a taken machine, another place, half an
 * hour. Rules only, so it works with no signal. The same rules are in the
 * backend's fit.py; change both. The same cases
 * (backend/tests/workout_fit_cases.json) are run against both. */
import type { Library } from "./catalog";
import { CARDIO_SECONDS, estimateMinutes, isAvailable, isCardio, isHard, loadEquipment } from "./science";
import type { Exercise, Kit, Place, Prescription, Settings, WorkoutData } from "./types";

const FEWEST_SETS = 2;
const FEWEST_EXERCISES = 2;

/** The last day each exercise was really trained. */
export function lastDone(data: Pick<WorkoutData, "workouts">): Map<string, string> {
  const out = new Map<string, string>();
  for (const w of data.workouts)
    for (const we of w.exercises) if (we.sets.some(isHard) && w.date > (out.get(we.exercise_id) ?? "")) out.set(we.exercise_id, w.date);
  return out;
}

const share = (a: string[], b: string[]) => a.some((x) => b.includes(x));

/** What trains the same muscles with what's there, best first: the same main
 *  muscle, the same movement, something else than what's taken, one they've
 *  done before. */
export function swaps(data: WorkoutData, lib: Library, exerciseId: string, { notThese = [], most = 5 }: { notThese?: string[]; most?: number } = {}): Exercise[] {
  const ex = lib.byId[exerciseId];
  if (!ex) return [];
  const s = data.settings;
  const no = new Set([exerciseId, ...notThese, ...(s.avoid_exercises ?? [])]);
  const done = lastDone(data);
  const scored: [number, string, Exercise][] = [];
  for (const b of Object.values(lib.byId)) {
    if (no.has(b.id) || b.archived || b.class || !isAvailable(b, s)) continue;
    if (isCardio(ex) || isCardio(b)) {
      if (!(isCardio(ex) && isCardio(b))) continue;
    } else if (!share(ex.primary, b.primary)) continue;
    const score =
      (b.primary[0] === ex.primary[0] ? 0 : 6) +
      (b.pattern === ex.pattern ? 0 : 3) +
      (b.compound === ex.compound ? 0 : 2) +
      (!ex.secondary.length || share(ex.secondary, b.secondary) ? 0 : 2) +
      (b.log === ex.log ? 0 : 1) +
      // The bench is taken: another lift on the bench doesn't help. For a
      // treadmill it's another machine, not a kayak.
      (isCardio(ex) ? (b.equipment === ex.equipment ? 0 : 4) : loadEquipment(b, s) === loadEquipment(ex, s) ? 1 : 0) +
      (done.has(b.id) ? 0 : 2);
    scored.push([score, done.get(b.id) ?? "", b]);
  }
  scored.sort((x, y) => x[0] - y[0] || (x[1] === y[1] ? 0 : x[1] > y[1] ? -1 : 1) || (x[2].name < y[2].name ? -1 : x[2].name > y[2].name ? 1 : 0));
  return scored.slice(0, most).map((x) => x[2]);
}

/** The same work with another exercise: the old one's weight means nothing for it. */
export function swapped(rx: Prescription, ex: Exercise): Prescription {
  const timed = ex.log === "duration" || ex.log === "distance";
  return {
    ...rx,
    exercise_id: ex.id,
    load_kg: null,
    load_pct: null,
    seconds: timed ? rx.seconds || (isCardio(ex) ? CARDIO_SECONDS : 30) : null,
    ...(timed ? {} : { meters: null }),
  };
}

export type Fitted = { what: "swap"; exercise_id: string; to: string; sets: number } | { what: "out"; exercise_id: string; sets: number } | { what: "sets"; exercise_id: string; from: number; sets: number };

/** The exercises as they'll be for the equipment that's there and, when it is
 *  given, the time; and what changed. The plan itself isn't touched. Small
 *  lifts go first, the last one first; then single sets, never below two; then
 *  the last exercises. The first two always stay. */
export function fit(data: WorkoutData, lib: Library, rxs: Prescription[], minutes?: number | null): { exercises: Prescription[]; changes: Fitted[] } {
  const s = data.settings;
  const out: Prescription[] = [];
  let changes: Fitted[] = [];
  const taken = new Set(rxs.map((r) => r.exercise_id));
  for (const rx of rxs) {
    const ex = lib.byId[rx.exercise_id];
    if (!ex || isAvailable(ex, s)) {
      out.push({ ...rx });
      continue;
    }
    const other = swaps(data, lib, ex.id, { notThese: [...taken], most: 1 })[0];
    if (!other) {
      changes.push({ what: "out", exercise_id: ex.id, sets: rx.sets });
      continue;
    }
    taken.add(other.id);
    out.push(swapped(rx, other));
    changes.push({ what: "swap", exercise_id: ex.id, to: other.id, sets: rx.sets });
  }
  if (!minutes) return { exercises: out, changes };

  const long = () => estimateMinutes(out, lib, s) > minutes * 1.1;
  const small = (rx: Prescription) => {
    const ex = lib.byId[rx.exercise_id];
    return !!ex && !ex.compound && !isCardio(ex);
  };
  const leaveOut = (i: number) => {
    const [rx] = out.splice(i, 1);
    // What was swapped in only a moment ago simply isn't there.
    const was = changes.find((c) => c.what === "swap" && c.to === rx.exercise_id);
    if (was) changes = changes.filter((c) => c !== was);
    changes.push({ what: "out", exercise_id: was ? was.exercise_id : rx.exercise_id, sets: rx.sets });
  };
  while (long() && out.length > FEWEST_EXERCISES) {
    const i = out.map(small).lastIndexOf(true);
    if (i < 0) break;
    leaveOut(i);
  }
  const before = new Map(out.map((r) => [r.id, r.sets]));
  while (long()) {
    let most = -1;
    out.forEach((r, i) => {
      if (r.sets > FEWEST_SETS && (most < 0 || r.sets >= out[most].sets)) most = i;
    });
    if (most < 0) break;
    out[most].sets -= 1;
  }
  while (long() && out.length > FEWEST_EXERCISES) leaveOut(out.length - 1);
  for (const r of out) {
    const from = before.get(r.id) ?? r.sets;
    if (r.sets !== from) changes.push({ what: "sets", exercise_id: r.exercise_id, from, sets: r.sets });
  }
  return { exercises: out, changes };
}

/** The choice on Today: as long as planned, shorter, and half. */
export function times(s: Settings): number[] {
  const full = s.session_minutes || 60;
  if (full >= 55) return [full, 40, 25];
  if (full >= 35) return [full, 5 * Math.floor((full * 0.7) / 5 + 0.5), 5 * Math.floor((full * 0.45) / 5 + 0.5)];
  return [full];
}

/** How long there is on that day, if less than usual was said. */
export function minutesToday(data: WorkoutData, day: string): number | null {
  const t = data.today;
  return t && t.date === day && t.minutes < (data.settings.session_minutes || 60) ? t.minutes : null;
}

/* ------------------------------------------------------------- places */

const KIT: (keyof Kit)[] = ["equipment", "dumbbells_kg", "dumbbell_step_kg", "dumbbell_max_kg", "kettlebells_kg", "machine_step_kg", "bar_kg", "ez_bar_kg", "trap_bar_kg", "plates"];
export const MAX_PLACES = 8;

/** There is always one (a file from before there were places has none yet). */
export function placesOf(s: Settings): Place[] {
  if (s.places?.length) return s.places;
  const kit = Object.fromEntries(KIT.map((k) => [k, s[k]])) as unknown as Kit;
  return [{ id: "p1", name: s.equipment.includes("full_gym") ? "Gym" : "Home", ...kit }];
}

export const placeNow = (s: Settings): Place => placesOf(s).find((p) => p.id === s.place) ?? placesOf(s)[0];

const take = (to: Kit, from: Kit) => {
  for (const k of KIT) (to as unknown as Record<string, unknown>)[k] = structuredClone(from[k]);
};

/** A mutator: be at that place now. The one they leave keeps its equipment. */
export function goToPlace(s: Settings, id: string): void {
  s.places = placesOf(s);
  const to = s.places.find((p) => p.id === id);
  if (!to) return;
  const here = s.places.find((p) => p.id === s.place) ?? s.places[0];
  take(here, s);
  s.place = id;
  take(s, to);
}
