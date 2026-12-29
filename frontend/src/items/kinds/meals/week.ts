import { addDays, fmtNum } from "@/items/ui";

import { lowestFor } from "./TargetsSheet";
import { energy, meals, targetsFor, total } from "./lib";
import type { MealsData } from "./types";

export interface WeekDay {
  d: string;
  kcal: number | null;
  target: number;
}
export interface Week {
  days: WeekDay[];
  /** On an average day; null when nothing is written down. */
  avg: { kcal: number; protein: number; carbs: number; fat: number; fibre: number } | null;
  of: { kcal: number; protein: number; carbs: number; fat: number; fibre: number };
  /** The days it's reckoned from: today only when it's done. */
  n: number;
}

/** The last seven days. Today is still being eaten, so it doesn't count yet. */
export function weekOf(file: MealsData, today: string): Week {
  const data = meals(file);
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
  const rows = days.map((d) => {
    const x = data.days[d];
    const has = !!x?.entries.length;
    return { d, has, done: d !== today || !!x?.complete, n: has ? total(x.entries) : null, t: targetsFor(data.targets, d) };
  });
  const full = rows.filter((r) => r.has && r.done);
  const use = full.length ? full : rows.filter((r) => r.has);
  const mean = (get: (r: (typeof rows)[number]) => number) => use.reduce((a, r) => a + get(r), 0) / (use.length || 1);
  const keys = ["kcal", "protein", "carbs", "fat", "fibre"] as const;
  const of = Object.fromEntries(keys.map((k) => [k, use.length ? mean((r) => r.t[k]) : data.targets[k]])) as Week["of"];
  const avg = use.length ? (Object.fromEntries(keys.map((k) => [k, mean((r) => r.n![k])])) as NonNullable<Week["avg"]>) : null;
  return { days: rows.map((r) => ({ d: r.d, kcal: r.n?.kcal ?? null, target: r.t.kcal })), avg, of, n: use.length };
}

const ten = (n: number) => fmtNum(Math.round(n / 10) * 10);

/** The week in a sentence or two. It says what is, never good or bad. */
export function weekWords(w: Week, file: MealsData): { first: string; rest: string; care: string } {
  const data = meals(file);
  const s = data.settings;
  const word = s.energy_unit === "kJ" ? "kilojoules" : "calories";
  if (!w.avg) return { first: "Nothing written down this week yet.", rest: "A few days is enough to see how it goes.", care: "" };
  const e = (n: number) => ten(energy(n, s));
  if (w.n < 3) return { first: `About ${e(w.avg.kcal)} ${word} a day,`, rest: `from ${w.n === 1 ? "one day" : "two days"} so far. After a few more this says how your week goes.`, care: "" };
  const diff = w.of.kcal - w.avg.kcal;
  const near = Math.abs(diff) < w.of.kcal * 0.04;
  const about = near ? "right around your target." : `${e(Math.abs(diff))} ${diff > 0 ? "under" : "over"} your target.`;
  const short = [
    ["Protein", w.avg.protein, w.of.protein],
    ["Fibre", w.avg.fibre, w.of.fibre],
  ].find(([, have, want]) => (want as number) > 0 && (have as number) < (want as number) * 0.85);
  const watch = short ? ` ${short[0]} is the one to watch: ${fmtNum(short[1] as number)}\u00a0g of ${fmtNum(short[2] as number)}.` : " Protein is where you want it.";
  const low = w.avg.kcal < lowestFor(data.profile);
  return {
    first: `About ${e(w.avg.kcal)} ${word} a day,`,
    rest: about + (low ? "" : watch),
    care: low ? "If that was everything you ate, it's less than a body needs. Please talk to a doctor or dietitian about it." : "",
  };
}
