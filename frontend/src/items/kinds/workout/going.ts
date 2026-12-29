/* How it's going, in words: worked out from what was done, never guessed. */
import { addDays, parseDay, todayISO } from "@/items/ui";

import type { Ctx } from "./ctx";
import { GROUPS } from "./muscles";
import { nameOf, plural } from "./say";
import { fmtW, isCardio, isHard, sessionStats, weekStartOf, weeklyVolume, type Session } from "./science";
import type { Exercise, MuscleInfo, Settings, WorkoutData } from "./types";

/** How strong a session was in one number, to compare it with others. */
export function strength(h: Session, ex: Exercise, s: Settings): number {
  const st = sessionStats(h.we, ex, s);
  return (ex.log === "weight_reps" ? st.e1rm : ex.log === "distance" ? st.maxMeters : ex.log === "duration" ? st.maxSeconds : st.maxReps) ?? 0;
}

export interface Lift {
  ex: Exercise;
  /** One number per session since then, oldest first: the same weeks as `say`. */
  line: number[];
  /** Heaviest of the last sessions against the first ones, in kg (or reps). */
  by: number;
  /** "+7.5 kg", "+3 reps", "the same", "2.5 kg less". */
  say: string;
  /** "85 kg × 8" */
  now: string;
  up: boolean;
  down: boolean;
}

/** The lifts they do most, and how each changed in the last twelve weeks. */
export function lifts(data: WorkoutData, ctx: Ctx, most = 5, today = todayISO()): { since: string; list: Lift[] } {
  const s = data.settings;
  const from = addDays(today, -84);
  const rows: (Lift & { n: number; first: string })[] = [];
  for (const [id, all] of ctx.hist) {
    const ex = ctx.lib.get(id);
    if (isCardio(ex) || ex.log === "duration" || ex.log === "distance") continue;
    const list = all.filter((h) => h.workout.date >= from && !h.workout.deload && h.we.sets.some(isHard));
    if (list.length < 3) continue;
    const score = (h: Session) => strength(h, ex, s);
    // What's drawn follows what's said: the weight, then the repetitions.
    const drawn = (h: Session) => {
      const sets = h.we.sets.filter(isHard);
      const most = top(h);
      return ex.log === "weight_reps" ? most + Math.max(0, ...sets.filter((x) => x.kg === most).map((x) => x.reps ?? 0)) * 0.1 : most;
    };
    const top = (h: Session) => Math.max(0, ...h.we.sets.filter(isHard).map((x) => (ex.log === "weight_reps" ? x.kg ?? 0 : x.reps ?? 0)));
    const two = (xs: Session[], of: (h: Session) => number) => Math.max(...xs.map(of));
    const [a, b] = [list.slice(0, 2), list.slice(-2)];
    // Heavier is what is said; with the same weight more repetitions count.
    const by = two(b, top) - two(a, top);
    const grew = two(b, score) - two(a, score);
    const flat = Math.abs(grew) < Math.max(0.5, two(a, score) * 0.01);
    const reps = ex.log !== "weight_reps";
    const say = by > 0.01 && grew > 0 ? `+${reps ? plural(by, "rep") : fmtW(by, s)}` : flat ? "about the same" : grew > 0 ? "more reps" : by < -0.01 ? `${reps ? plural(-by, "rep") : fmtW(-by, s)} less` : "fewer reps";
    const last = list[list.length - 1].we.sets.filter(isHard).sort((x, y) => (y.kg ?? 0) - (x.kg ?? 0) || (y.reps ?? 0) - (x.reps ?? 0))[0];
    rows.push({ ex, line: list.map(drawn), by, say, now: reps ? plural(last.reps ?? 0, "rep") : `${fmtW(last.kg ?? 0, s)} × ${last.reps ?? 0}`, up: !flat && grew > 0, down: !flat && grew < 0, n: list.length + (ex.compound ? 100 : 0), first: list[0].workout.date });
  }
  rows.sort((x, y) => y.n - x.n || y.line.length - x.line.length);
  const list = rows.slice(0, most);
  return { since: list.map((x) => x.first).sort()[0] ?? from, list };
}

const NUMBER = ["none", "one", "two", "three", "four", "five", "six", "seven", "eight"];

/** The sentence at the top. */
export function headline(data: WorkoutData, list: Lift[], today = todayISO()): string {
  const up = list.filter((x) => x.up).length;
  const down = list.filter((x) => x.down).length;
  const n = list.length;
  if (n >= 2 && up === n) return n === 2 ? "Stronger on both big lifts" : `Stronger on all ${NUMBER[n]} big lifts`;
  if (n === 1 && up) return `Stronger on ${nameOf(list[0].ex).toLowerCase()}`;
  if (n >= 2 && up > 0 && up >= down) return `Stronger on ${NUMBER[up]} of your ${NUMBER[n]} big lifts`;
  const lately = data.workouts.filter((w) => w.date > addDays(today, -28)).length;
  if (n >= 2 && down > up) return "A step back these weeks";
  if (n) return "Holding steady";
  if (!lately) return data.workouts.length ? "It's been a while" : "Nothing yet";
  return `${lately === 1 ? "One workout" : `${NUMBER[lately] ? NUMBER[lately][0].toUpperCase() + NUMBER[lately].slice(1) : lately} workouts`} in four weeks`;
}

/** "Since the middle of October" */
export function sinceWhen(day: string): string {
  const d = parseDay(day);
  const n = d.getDate();
  return `Since the ${n <= 10 ? "start" : n <= 20 ? "middle" : "end"} of ${d.toLocaleDateString(undefined, { month: "long" })}`;
}

/* ------------------------------------------------------------- muscles */

export type Enough = "none" | "low" | "enough" | "plenty" | "lot";
export const ENOUGH: Record<Enough, string> = { none: "nothing", low: "a bit low", enough: "enough", plenty: "plenty", lot: "more than needed" };

export function enough(m: MuscleInfo, sets: number): Enough {
  if (sets <= 0) return "none";
  if (sets < Math.max(1, m.mev)) return "low";
  if (sets < m.mav[1]) return "enough";
  return sets <= m.mrv ? "plenty" : "lot";
}

/** The last week that is over: the one that's going would always look low. */
export const lastWeek = (s: Settings, today = todayISO()) => addDays(weekStartOf(today, s), -7);

export interface Part {
  id: string;
  label: string;
  is: Enough;
  /** How full its bar is, 0 to 1. */
  share: number;
}

/** By part of the body, as a person thinks of it: all its muscles together,
 *  so that calves alone don't make the legs look neglected, and one of them
 *  can't make up for the others either. */
export function parts(data: WorkoutData, ctx: Ctx, week: string): Part[] {
  const sets = weeklyVolume(data, ctx.lib, week, "logged");
  const muscles = ctx.lib.catalog.muscles;
  return GROUPS.map((g) => {
    const own = g.of.filter((m) => muscles[m]?.mev > 0);
    const of = (own.length ? own : g.of).filter((m) => muscles[m]).map((m) => ({ ...muscles[m], sets: sets[m] ?? 0 }));
    const all = (get: (m: (typeof of)[number]) => number) => of.reduce((n, m) => n + get(m), 0);
    const done = all((m) => m.sets);
    const got = all((m) => Math.min(1, m.sets / Math.max(1, m.mev))) / Math.max(1, of.length);
    const is: Enough = !done ? "none" : got < 0.8 ? "low" : done < all((m) => m.mav[1]) ? "enough" : done <= all((m) => m.mrv) ? "plenty" : "lot";
    return { id: g.id, label: g.label, is, share: all((m) => Math.min(1, m.sets / ((m.mav[0] + m.mav[1]) / 2))) / Math.max(1, of.length) };
  });
}
