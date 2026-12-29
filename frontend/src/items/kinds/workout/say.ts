/* The words of the Workout app: exercises as somebody at the gym says them,
 * sets, weights, how long and when. */
import { parseDay, todayISO } from "@/items/ui";

import type { Library } from "./catalog";
import { doneSets } from "./live";
import { fmtW, isCardio, isHard, setType } from "./science";
import type { Exercise, How, Prescription, SetLog, Settings, Workout, WorkoutExercise } from "./types";

export const nameOf = (ex: Exercise) => ex.short || ex.name;
export const lower = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const listed = (xs: string[]) => (xs.length < 2 ? xs[0] ?? "" : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

const KIT: Record<string, string> = {
  barbell: "Barbell", dumbbell: "Dumbbells", kettlebell: "Kettlebell", cable: "Cable", machine: "Machine", smith: "Smith machine", ez_bar: "EZ bar", trap_bar: "Trap bar",
  band: "Band", rings: "Rings", sled: "Sled", bench: "Bench", bodyweight: "Body weight", pullup_bar: "Pull-up bar", dip_station: "Dip bars", cardio: "", rack: "Rack",
};
/** Done with one dumbbell, or one after the other. */
const ONE = new Set(["db_row", "db_pullover", "concentration_curl", "db_overhead_ext", "goblet_squat", "suitcase_carry", "db_hip_thrust", "db_single_leg_rdl"]);
export const kitOf = (ex: Exercise) => (ex.equipment === "dumbbell" && ONE.has(ex.id) ? "Dumbbell" : KIT[ex.equipment] ?? "");
/** A weight in each hand. */
export const inEach = (ex: Exercise) => ex.equipment === "dumbbell" && !ONE.has(ex.id);

/** "Chest, shoulders and triceps". Names a person uses, each once. */
const MUSCLE: Record<string, string> = {
  chest: "chest", front_delts: "shoulders", side_delts: "shoulders", rear_delts: "back of the shoulders", triceps: "triceps", biceps: "biceps", forearms: "forearms", lats: "back", upper_back: "upper back",
  traps: "traps", lower_back: "lower back", abs: "belly", obliques: "sides", glutes: "glutes", quads: "front of the legs", hamstrings: "back of the legs", adductors: "inner legs", abductors: "outer hips", calves: "calves",
};
export const musclesOf = (ids: string[]) => listed([...new Set(ids.map((m) => MUSCLE[m] ?? m.replace(/_/g, " ")))]);
export const upper = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/* ------------------------------------------------------------ amounts */

export function sayTime(seconds: number): string {
  if (seconds < 100) return `${seconds} seconds`;
  return sayMinutes(seconds);
}
/** "52 minutes", "1 h 7 min". */
export function sayMinutes(seconds: number | null | undefined): string {
  const m = Math.max(1, Math.round((seconds ?? 0) / 60));
  return m < 60 ? plural(m, "minute") : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
export const sayFar = (meters: number) => (meters >= 1000 ? `${+(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`);
/** 3:07 */
export const clock = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}` : Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** "6–8" */
const range = (rx: Pick<Prescription, "reps_min" | "reps_max">) => (rx.reps_min === rx.reps_max ? `${rx.reps_min}` : `${rx.reps_min}–${rx.reps_max}`);

/** "4 × 6–8", "3 × 45 seconds", "20 minutes". */
export function sayPlan(rx: Prescription, ex: Exercise): string {
  if (ex.log === "duration" || ex.log === "distance") {
    const far = rx.meters ? sayFar(rx.meters) : "";
    const long = rx.seconds ? sayTime(rx.seconds) : "";
    const once = far && long ? `${far}, ${long}` : far || long;
    return rx.sets > 1 ? (once ? `${rx.sets} × ${once}` : plural(rx.sets, "set")) : once || "once";
  }
  return `${rx.sets} × ${range(rx)}`;
}

/** What to aim for in one set: "6–8 each time". */
export function sayAim(rx: Prescription | null | undefined, ex: Exercise): string {
  if (!rx) return "";
  if (ex.log === "duration" || ex.log === "distance") return rx.meters ? sayFar(rx.meters) : rx.seconds ? sayTime(rx.seconds) : "";
  return range(rx);
}

/** One set on a chip or in a row: "85 × 8", "12", "45 s". */
export function saySet(x: SetLog, ex: Exercise, s: Settings, unit = false): string {
  const kg = x.kg ? fmtW(x.kg, s, unit) : "";
  switch (ex.log) {
    case "duration": {
      const t = isCardio(ex) ? `${Math.round((x.seconds ?? 0) / 60)} min` : (x.seconds ?? 0) < 100 ? `${x.seconds ?? 0} s` : clock(x.seconds ?? 0);
      return kg ? `${kg} × ${t}` : t;
    }
    case "distance": {
      const far = x.meters ? sayFar(x.meters) : "";
      const t = x.seconds ? clock(x.seconds) : "";
      return [kg, far && t ? `${far} in ${t}` : far || t].filter(Boolean).join(" × ");
    }
    case "bodyweight_reps":
      return `${x.reps ?? 0}${kg ? ` + ${kg}` : ""}`;
    case "assisted":
      return `${x.reps ?? 0}${kg ? `, ${kg} help` : ""}`;
    default:
      return `${kg || "0"} × ${x.reps ?? 0}`;
  }
}

/** "82.5 kg × 8, 8, 7", or set by set where the weight changed. */
export function saySets(sets: SetLog[], ex: Exercise, s: Settings): string {
  const hard = sets.filter((x) => isHard(x) && setType(x) !== "drop");
  if (!hard.length) return "";
  const same = hard.every((x) => (x.kg ?? 0) === (hard[0].kg ?? 0));
  if (same && ex.log !== "duration" && ex.log !== "distance") {
    const reps = hard.map((x) => x.reps ?? 0).join(", ");
    const kg = hard[0].kg ? fmtW(hard[0].kg, s) : "";
    if (!kg) return reps;
    return ex.log === "weight_reps" ? `${kg} × ${reps}` : ex.log === "assisted" ? `${reps} with ${kg} help` : `${reps} with ${kg} more`;
  }
  return hard.map((x) => saySet(x, ex, s)).join(", ") + (hard.some((x) => x.kg) && ex.log === "weight_reps" ? ` ${s.units}` : "");
}

/* -------------------------------------------------------------- workouts */

export const HOW: Record<Exclude<How, "">, string> = { easy: "Easy", steady: "Steady", hard: "Hard" };
export const setsIn = (w: Workout) => w.exercises.reduce((n, we) => n + doneSets(we).filter(isHard).length, 0);

/** A run, a swim, a class and nothing else. */
export const isActivity = (w: Workout, lib: Library) => w.exercises.length > 0 && w.exercises.every((we) => isCardio(lib.get(we.exercise_id)));

/** "52 minutes, 18 sets", "5 km in 28 minutes, easy" (science.py in_short). */
export function inShort(w: Workout, lib: Library): string {
  const time = w.duration_s && w.duration_s >= 30 ? sayMinutes(w.duration_s) : "";
  if (!isActivity(w, lib)) return [time, plural(setsIn(w), "set")].filter(Boolean).join(", ");
  const meters = w.exercises.reduce((n, we) => n + we.sets.reduce((m, x) => m + (x.meters ?? 0), 0), 0);
  const far = meters ? sayFar(meters) : "";
  return [far && time ? `${far} in ${time}` : far || time, w.how || ""].filter(Boolean).join(", ");
}

/* ------------------------------------------------------------------ days */

const daysTo = (day: string) => Math.round((parseDay(day).getTime() - parseDay(todayISO()).getTime()) / 86_400_000);
export const weekday = (day: string, how: "long" | "short" | "narrow" = "long") => parseDay(day).toLocaleDateString(undefined, { weekday: how });
export const dayOf = (day: string) => String(parseDay(day).getDate());

/** "Today", "Tomorrow", "Thursday", "12 March". */
export function sayDay(day: string): string {
  const n = daysTo(day);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n === -1) return "Yesterday";
  if (n > 1 && n < 7) return weekday(day);
  const d = parseDay(day);
  return d.toLocaleDateString(undefined, { day: "numeric", month: Math.abs(n) > 300 ? "short" : "long", ...(Math.abs(n) > 300 ? { year: "numeric" } : {}) });
}
export const daysAgo = (day: string) => -daysTo(day);

/** "5:30 pm" */
export const sayClock = (hhmm: string | null | undefined) => (hhmm ? new Date(`2026-01-01T${hhmm}:00`).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "");

/** What was said about an exercise the last time something was. */
export const noteBefore = (hist: { we: WorkoutExercise }[] | undefined) => [...(hist ?? [])].reverse().find((h) => h.we.notes?.trim())?.we.notes?.trim() ?? "";
