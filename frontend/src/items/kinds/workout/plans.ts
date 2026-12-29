/*
 * Ready-made plans: a sensible week without asking anybody. Each place in a
 * session lists exercises in the order they're preferred, and the first that
 * can be done with their equipment is taken: the same plan works in a gym, at
 * home, or with nothing. The weights follow from what they lift.
 */
import { addDays, todayISO, uid } from "@/items/ui";

import type { Library } from "./catalog";
import { isAvailable, isCardio, weekStartOf } from "./science";
import type { PlannedSession, Prescription, Program, Routine, Settings, WorkoutData } from "./types";

type Slot = { pick: string[]; sets: number; reps: [number, number]; seconds?: number; optional?: boolean };
export interface Plan {
  id: string;
  name: string;
  /** Days a week; two numbers are a choice. */
  days: number[];
  for: string;
  say: string;
  routines: { name: string; slots: Slot[] }[];
}

const S = {
  squat: ["back_squat", "hack_squat", "goblet_squat", "bodyweight_squat"],
  hinge: ["rdl", "db_rdl", "single_leg_glute_bridge"],
  deadlift: ["deadlift", "trap_bar_deadlift", "db_rdl", "back_extension"],
  hpush: ["bench_press", "db_bench", "machine_chest_press", "pushup"],
  incline: ["incline_bench", "db_incline_bench", "smith_incline_press", "pushup"],
  vpush: ["ohp", "db_shoulder_press", "machine_shoulder_press", "band_overhead_press", "pike_pushup"],
  hpull: ["barbell_row", "db_row", "seated_cable_row", "inverted_row", "band_row"],
  row2: ["seated_cable_row", "chest_supported_row", "db_row", "inverted_row", "band_row"],
  vpull: ["lat_pulldown", "pullup", "assisted_pullup", "band_pulldown"],
  chin: ["chinup", "close_grip_pulldown", "lat_pulldown", "band_pulldown"],
  lunge: ["bulgarian_split_squat", "db_walking_lunge", "barbell_lunge", "walking_lunge"],
  legcurl: ["lying_leg_curl", "seated_leg_curl", "nordic_curl", "single_leg_glute_bridge"],
  legext: ["leg_extension", "cossack_squat"],
  hipthrust: ["hip_thrust", "db_hip_thrust", "glute_drive", "glute_bridge"],
  lateral: ["db_lateral_raise", "cable_lateral_raise", "machine_lateral_raise", "band_lateral_raise"],
  rear: ["face_pull", "reverse_pec_deck", "db_rear_delt_fly", "band_pull_apart"],
  fly: ["cable_fly", "pec_deck", "db_fly"],
  curl: ["db_curl", "ez_curl", "barbell_curl", "cable_curl", "band_curl"],
  hammer: ["hammer_curl", "cable_curl", "band_curl"],
  triceps: ["triceps_pushdown", "db_overhead_ext", "skull_crusher", "band_pushdown", "diamond_pushup"],
  calves: ["standing_calf_raise", "db_calf_raise", "bw_calf_raise"],
  core: ["hanging_leg_raise", "cable_crunch", "ab_wheel", "reverse_crunch"],
  plank: ["plank"],
};
const sl = (pick: string[], sets: number, reps: [number, number], extra: Partial<Slot> = {}): Slot => ({ pick, sets, reps, ...extra });

export const PLANS: Plan[] = [
  {
    id: "fb3",
    name: "Whole body",
    days: [3, 2],
    for: "The best start",
    say: "Two workouts that take turns. Everything gets its share each time, and there's a day to rest in between.",
    routines: [
      { name: "Whole body A", slots: [sl(S.squat, 3, [5, 8]), sl(S.hpush, 3, [5, 8]), sl(S.hpull, 3, [8, 10]), sl(S.lateral, 2, [12, 15]), sl(S.plank, 2, [1, 1], { seconds: 45 })] },
      { name: "Whole body B", slots: [sl(S.hinge, 3, [6, 10]), sl(S.vpush, 3, [6, 10]), sl(S.vpull, 3, [8, 12]), sl(S.lunge, 2, [8, 12]), sl(S.curl, 2, [10, 15])] },
    ],
  },
  {
    id: "ul4",
    name: "Upper and lower body",
    days: [4],
    for: "When you've trained a while",
    say: "Upper body one day, legs the next, each twice a week. More work for every muscle than a whole body plan.",
    routines: [
      { name: "Upper body A", slots: [sl(S.hpush, 4, [5, 8]), sl(S.hpull, 4, [6, 10]), sl(S.vpush, 3, [8, 10]), sl(S.vpull, 3, [8, 12]), sl(S.curl, 2, [10, 15]), sl(S.triceps, 2, [10, 15])] },
      { name: "Lower body A", slots: [sl(S.squat, 4, [5, 8]), sl(S.hinge, 3, [6, 10]), sl(S.legcurl, 3, [10, 12]), sl(S.calves, 3, [10, 15]), sl(S.core, 3, [10, 15])] },
      { name: "Upper body B", slots: [sl(S.incline, 3, [8, 12]), sl(S.chin, 4, [6, 10]), sl(S.row2, 3, [8, 12]), sl(S.lateral, 3, [12, 20]), sl(S.rear, 2, [12, 20]), sl(S.hammer, 2, [10, 15])] },
      { name: "Lower body B", slots: [sl(S.deadlift, 3, [3, 5]), sl(S.lunge, 3, [8, 12]), sl(S.legext, 3, [10, 15], { optional: true }), sl(S.hipthrust, 3, [8, 12]), sl(S.calves, 3, [10, 15])] },
    ],
  },
  {
    id: "ppl",
    name: "Push, pull, legs",
    days: [3, 6],
    for: "If you like to train often",
    say: "Pushing, pulling and legs each have a day of their own. Three days is a good week, six is a lot.",
    routines: [
      { name: "Push", slots: [sl(S.hpush, 4, [6, 10]), sl(S.vpush, 3, [8, 10]), sl(S.incline, 3, [8, 12]), sl(S.lateral, 3, [12, 20]), sl(S.triceps, 3, [10, 15])] },
      { name: "Pull", slots: [sl(S.vpull, 4, [6, 10]), sl(S.hpull, 3, [8, 12]), sl(S.rear, 3, [12, 20]), sl(S.curl, 3, [10, 15]), sl(S.hammer, 2, [10, 15])] },
      { name: "Legs", slots: [sl(S.squat, 4, [5, 8]), sl(S.hinge, 3, [6, 10]), sl(S.legcurl, 3, [10, 12]), sl(S.legext, 3, [10, 15], { optional: true }), sl(S.calves, 3, [10, 15])] },
    ],
  },
  {
    id: "5x5",
    name: "Five by five",
    days: [3],
    for: "To get strong at a few big lifts",
    say: "Three exercises each time, five sets of five. When all of them go well, a little more weight the next time.",
    routines: [
      { name: "Five by five A", slots: [sl(S.squat, 5, [5, 5]), sl(S.hpush, 5, [5, 5]), sl(S.hpull, 5, [5, 5])] },
      { name: "Five by five B", slots: [sl(S.squat, 5, [5, 5]), sl(S.vpush, 5, [5, 5]), sl(S.deadlift, 1, [5, 5])] },
    ],
  },
  {
    id: "min2",
    name: "Twice a week",
    days: [2],
    for: "For busy weeks",
    say: "Two workouts of three quarters of an hour. Enough to get stronger, and it fits in nearly any week.",
    routines: [
      { name: "First of the week", slots: [sl(S.squat, 3, [6, 10]), sl(S.hpush, 3, [6, 10]), sl(S.vpull, 3, [8, 12]), sl(S.fly, 2, [12, 15], { optional: true })] },
      { name: "Second of the week", slots: [sl(S.hinge, 3, [6, 10]), sl(S.vpush, 3, [8, 12]), sl(S.hpull, 3, [8, 12]), sl(S.calves, 2, [10, 15])] },
    ],
  },
];

/** Which one to show first: what fits their days and how long they've trained. */
export const bestFirst = (s: Settings): Plan[] => {
  const days = s.training_days.length || s.days_per_week;
  const score = (p: Plan) => -2 * Math.min(...p.days.map((d) => Math.abs(d - days))) + (s.experience === "beginner" && p.id === "fb3" ? 2 : 0) + (s.goal === "strength" && p.id === "5x5" ? 1 : 0);
  return [...PLANS].sort((a, b) => score(b) - score(a));
};

/** The plan's workouts, with exercises for the equipment they have. */
export function resolve(p: Plan, lib: Library, s: Settings): Routine[] {
  return p.routines.map((day) => {
    const exercises: Prescription[] = [];
    const used = new Set<string>();
    for (const slot of day.slots) {
      const ok = slot.pick.filter((id) => lib.byId[id] && !used.has(id) && !s.avoid_exercises.includes(id));
      const id = ok.find((x) => isAvailable(lib.get(x), s)) ?? (slot.optional ? null : ok[0]);
      if (!id) continue;
      used.add(id);
      exercises.push({ ...newRx(id, lib, slot.sets), reps_min: slot.reps[0], reps_max: slot.reps[1], ...(lib.get(id).log === "duration" ? { reps_min: 1, reps_max: 1, seconds: slot.seconds ?? 45 } : {}) });
    }
    return { id: uid("r"), name: day.name, notes: "", exercises };
  });
}

export function newRx(id: string, lib: Library, sets = 3): Prescription {
  const ex = lib.get(id);
  const timed = ex.log === "duration" || ex.log === "distance";
  return {
    id: uid("x"),
    exercise_id: id,
    sets: isCardio(ex) ? 1 : sets,
    reps_min: timed ? 1 : ex.compound ? 6 : 10,
    reps_max: timed ? 1 : ex.compound ? 10 : 15,
    seconds: isCardio(ex) ? 1200 : timed ? 45 : null,
    meters: null,
    load_kg: null,
    load_pct: null,
    rest_s: null,
    superset: null,
    warmup: null,
    drop_sets: 0,
    notes: "",
  };
}

/** Weekdays (0 = Monday) to train on: theirs, topped up from an even spread. */
export function trainingDays(s: Settings, n: number): number[] {
  const pref = [...new Set(s.training_days ?? [])].sort((a, b) => a - b);
  if (pref.length >= n) return pref.slice(0, n);
  const spread: Record<number, number[]> = { 1: [0], 2: [0, 3], 3: [0, 2, 4], 4: [0, 1, 3, 4], 5: [0, 1, 2, 4, 5], 6: [0, 1, 2, 3, 4, 5], 7: [0, 1, 2, 3, 4, 5, 6] };
  const out = [...pref];
  for (const d of [...spread[Math.min(7, Math.max(1, n))], 0, 1, 2, 3, 4, 5, 6]) if (out.length < n && !out.includes(d)) out.push(d);
  return out.sort((a, b) => a - b);
}

export const WEEKS = 6;

/** Six weeks of it: five that build up, and an easy one to get over them. */
export function schedule(p: Plan, routines: Routine[], s: Settings, perWeek: number): { program: Program; sessions: PlannedSession[] } {
  const days = new Set(trainingDays(s, perWeek));
  const today = todayISO();
  const first = weekStartOf(today, s);
  const program: Program = {
    id: uid("g"),
    name: p.name,
    goal: s.goal,
    start_date: today,
    weeks: Array.from({ length: WEEKS }, (_, i) => ({ n: i + 1, label: i === WEEKS - 1 ? "Easy week" : `Week ${i + 1}`, deload: i === WEEKS - 1, notes: "" })),
    notes: "",
    status: "active",
  };
  const sessions: PlannedSession[] = [];
  let k = 0;
  for (let i = 0; i < WEEKS * 7; i++) {
    const d = addDays(first, i);
    const dow = (new Date(`${d}T12:00`).getDay() + 6) % 7;
    if (d < today || !days.has(dow)) continue;
    const r = routines[k++ % routines.length];
    const week = Math.floor(i / 7) + 1;
    const easy = week === WEEKS;
    sessions.push({
      id: uid("s"),
      date: d,
      time: null,
      name: r.name,
      notes: "",
      exercises: r.exercises.map((x) => ({ ...x, id: uid("x"), sets: easy ? Math.max(2, Math.ceil(x.sets * 0.6)) : x.sets })),
      program_id: program.id,
      week,
      deload: easy,
      status: "planned",
      workout_id: null,
    });
  }
  return { program, sessions };
}

/** A mutator: this plan from today on. What was still planned makes way. */
export function startPlan(d: WorkoutData, made: { program: Program; sessions: PlannedSession[] }): void {
  if (d.programs.some((p) => p.id === made.program.id)) return;
  const today = todayISO();
  for (const p of d.programs) if (p.status === "active") p.status = "done";
  d.programs.push(structuredClone(made.program));
  d.planned = [...d.planned.filter((p) => p.status !== "planned" || p.date < today), ...structuredClone(made.sessions)].sort((a, b) => (a.date + (a.time ?? "")).localeCompare(b.date + (b.time ?? "")));
}

/** …and back to what it was. */
export function undoPlan(d: WorkoutData, programId: string, was: { planned: PlannedSession[]; active: string[] }): void {
  d.programs = d.programs.filter((p) => p.id !== programId);
  for (const p of d.programs) if (was.active.includes(p.id)) p.status = "active";
  const have = new Set(was.planned.map((p) => p.id));
  d.planned = [...d.planned.filter((p) => p.program_id !== programId && !have.has(p.id)), ...structuredClone(was.planned)].sort((a, b) => (a.date + (a.time ?? "")).localeCompare(b.date + (b.time ?? "")));
}
