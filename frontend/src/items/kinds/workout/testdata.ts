/* A small file to test with. */
import { libraryFor } from "./catalog";
import { BUNDLED_CATALOG } from "./catalogData";
import type { Prescription, SetLog, Settings, Workout, WorkoutData } from "./types";

export const SETTINGS: Settings = {
  units: "kg", bodyweight_kg: 80, sex: "", birth_year: null, experience: "intermediate", goal: "general", days_per_week: 3, session_minutes: 60, training_days: [],
  equipment: ["full_gym"], dumbbells_kg: [], dumbbell_step_kg: 2, dumbbell_max_kg: null, kettlebells_kg: [8, 12, 16, 20, 24, 28, 32], machine_step_kg: 5, bar_kg: 20, ez_bar_kg: 10, trap_bar_kg: 25,
  plates: [25, 20, 15, 10, 5, 2.5, 1.25].map((kg) => ({ kg, pairs: 10 })),
  injuries: "", avoid_exercises: [], rest_compound_s: 180, rest_isolation_s: 90, e1rm_formula: "epley", week_start: "mon", reminders: false, reminder_time: "08:00", remind_before_min: 60,
  vibrate: true, sound: true, warmups: true, onboarded: true,
};

export const file = (over: Partial<WorkoutData> = {}, settings: Partial<Settings> = {}): WorkoutData => ({ settings: { ...SETTINGS, ...settings }, exercises: [], routines: [], programs: [], planned: [], workouts: [], active: null, ...over });
export const library = (d: WorkoutData = file()) => libraryFor(d, BUNDLED_CATALOG);
export const counter = () => {
  let n = 0;
  return (p: string) => `${p}${++n}`;
};
export const rx = (exercise_id: string, sets = 3, more: Partial<Prescription> = {}): Prescription => ({ id: `rx_${exercise_id}`, exercise_id, sets, reps_min: 6, reps_max: 8, ...more });
export const did = (id: string, kg: number | null, reps: number, more: Partial<SetLog> = {}): SetLog => ({ id, kg, reps, done: true, ...more });
/** A finished workout: ``past("w1", "2026-10-20", { bench_press: [[80, 8], [80, 7]] })``. */
export const past = (id: string, date: string, lifts: Record<string, [number | null, number][]>): Workout => ({
  id, name: "Workout", date, started_at: `${date}T17:30:00+10:00`, ended_at: `${date}T18:22:00+10:00`, duration_s: 3120,
  exercises: Object.entries(lifts).map(([exercise_id, sets]) => ({ id: `${id}_${exercise_id}`, exercise_id, sets: sets.map(([kg, reps], i) => did(`${id}_${exercise_id}_${i}`, kg, reps)) })),
});
