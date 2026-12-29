/* What went better than the last time, for the screen after a workout. */
import type { Ctx } from "./ctx";
import { nameOf, plural, saySets } from "./say";
import { fmtW, isHard, PR_PRIORITY } from "./science";
import type { Settings, Workout } from "./types";

export interface Better {
  id: string;
  name: string;
  did: string;
  /** "Heaviest ever", "Your best ever", "+2.5 kg", "2 reps more", "First time". */
  say: string;
}

export function better(w: Workout, ctx: Ctx, s: Settings, most = 5): Better[] {
  const prs = ctx.prs.get(w.id) ?? [];
  const out: (Better & { rank: number })[] = [];
  for (const we of w.exercises) {
    const ex = ctx.lib.get(we.exercise_id);
    const hard = we.sets.filter(isHard);
    if (!hard.length || out.some((x) => x.id === ex.id)) continue;
    const row = (say: string, rank: number) => out.push({ id: ex.id, name: nameOf(ex), did: saySets(we.sets, ex, s), say, rank });
    const earlier = (ctx.hist.get(ex.id) ?? []).filter((h) => h.workout.id !== w.id && h.workout.date <= w.date && h.we.sets.some(isHard));
    const before = earlier.at(-1);
    const top = (xs: typeof hard) => Math.max(0, ...xs.map((x) => x.kg ?? 0));
    if (!before) {
      row("First time", 3);
      continue;
    }
    if (prs.some((p) => p.exerciseId === ex.id && PR_PRIORITY.indexOf(p.kind) < PR_PRIORITY.indexOf("volume"))) {
      const heaviest = ex.log === "weight_reps" && earlier.every((h) => top(h.we.sets.filter(isHard)) < top(hard) - 0.01);
      row(heaviest ? "Heaviest ever" : "Your best ever", 0);
      continue;
    }
    if (w.deload || before.workout.deload) continue;
    const was = before.we.sets.filter(isHard);
    const sum = (xs: typeof hard, of: "reps" | "seconds" | "meters") => xs.reduce((n, x) => n + (x[of] ?? 0), 0);
    const kg = top(hard) - top(was);
    if (ex.log === "weight_reps" && kg > 0.01) row(`+${fmtW(+kg.toFixed(3), s)}`, 1);
    else if (Math.abs(kg) <= 0.01 && sum(hard, "reps") > sum(was, "reps")) row(`${plural(sum(hard, "reps") - sum(was, "reps"), "rep")} more`, 2);
    else if (ex.log === "duration" && !ex.class && sum(hard, "seconds") > sum(was, "seconds") * 1.02) row("Longer", 2);
    else if (ex.log === "distance" && sum(hard, "meters") > sum(was, "meters") * 1.02) row("Farther", 2);
  }
  const real = out.filter((x) => x.rank < 3);
  return (real.length ? real : out).sort((a, b) => a.rank - b.rank).slice(0, most);
}
