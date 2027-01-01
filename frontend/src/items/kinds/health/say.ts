import { addDays, daysBetween, parseDay } from "@/items/ui/format";

import { look, type Look } from "./how";
import type { OwnLine } from "./lines";
import {
  ageYears, dailySeries, displayDecimals, ewma, fmtHours, fmtMetric, fmtNumber, fmtParts, goalFor, metricDef, rateToDisplay, SCALE_WORDS, toDisplay, typeable, unitLabel,
  type DayValue, type MetricDef,
} from "./metrics";
import type { HealthData, Reading } from "./types";
import { fromWhere, rowsOf } from "./watch";

/*
 * The words and numbers for one thing somebody keeps an eye on: its row, what
 * stands above its chart, and the chart itself. Averages in plain words; one
 * reading on its own is only ever a number.
 */

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** "17 December", with its year unless that is clear: this year, or within half a year. */
export function dayWords(day: string, today: string, short = false): string {
  return parseDay(day).toLocaleDateString("en-GB", { day: "numeric", month: short ? "short" : "long", ...(day.slice(0, 4) === today.slice(0, 4) || Math.abs(daysBetween(day, today)) < 180 ? {} : { year: "numeric" }) });
}

/** "Today", "Yesterday", "4 days ago", else the day. */
export function ago(day: string, today: string): string {
  const n = daysBetween(day, today);
  return n <= 0 ? "Today" : n === 1 ? "Yesterday" : n < 14 ? `${n} days ago` : dayWords(day, today);
}

/** "Tomorrow", "In 8 days", else the day. */
export function ahead(day: string, today: string): string {
  const n = daysBetween(today, day);
  return n <= 0 ? "Today" : n === 1 ? "Tomorrow" : n < 14 ? `In ${n} days` : dayWords(day, today);
}

/** One reading: "75.4 kg", "128/82", "6h 25m", "Good". */
export function valueOf(data: HealthData, def: MetricDef, r: Reading): string {
  if (def.kind === "bp") return `${r.sys}/${r.dia}`;
  if (def.kind === "scale") return SCALE_WORDS[Math.round(r.value ?? 0) - 1] ?? "";
  if (r.value === null) return r.quality ? `Slept ${["badly", "poorly", "okay", "well", "very well"][r.quality - 1]}` : "";
  if (def.id === "steps") return Math.round(r.value).toLocaleString();
  return fmtMetric(def, r.value, data.settings);
}

/** Measured while asleep: what it is, and the least its usual range is wide to each side (backend: nights.py). */
export const NIGHTLY: Record<string, { least: number; what: string }> = {
  hrv: { least: 4, what: "How much the time between two heartbeats varies while you sleep. It's very different from one person to the next, so only your own usual says something." },
  breathing: { least: 0.5, what: "Breaths a minute while you sleep." },
  skin: { least: 0.3, what: "How much warmer or cooler than usual you were while you slept." },
};
const SPAN = 30;
const ENOUGH = 7;

/** What's usual for them: the thirty days before ``day``, once there are seven of them. */
export function usualOf(data: HealthData, mid: string, day: string): { mean: number; low: number; high: number } | null {
  const def = metricDef(data, mid);
  const v = dailySeries(rowsOf(data, mid), mid, def?.agg ?? "avg", addDays(day, -SPAN), addDays(day, -1)).map((p) => p.v);
  if (v.length < ENOUGH) return null;
  const m = mean(v);
  const half = Math.max(NIGHTLY[mid]?.least ?? 0, 1.3 * Math.sqrt(mean(v.map((x) => (x - m) ** 2))));
  return { mean: m, low: m - half, high: m + half };
}

/** What it's worth now: the usual where there's enough for one, else the last. */
function shownValue(data: HealthData, def: MetricDef, l: Look, last: Reading): string {
  const s = data.settings;
  if (l.state !== "ok" || def.id === "glucose" || def.id === "temperature") return valueOf(data, def, last);
  if (def.kind === "bp") return `${l.sys}/${l.dia}`;
  const v = l.trend ?? l.avg ?? 0;
  if (def.kind === "scale") return SCALE_WORDS[Math.round(v) - 1] ?? "";
  if (def.id === "steps") return (Math.round(v / 100) * 100).toLocaleString();
  return fmtMetric(def, v, s);
}

/** Seldom written down: its last value, and since when it changed. */
const seldom = (def: MetricDef) => def.dim === "length" || !!def.custom || def.id === "temperature" || def.id === "water" || !typeable(def.id);

const SHORT: Record<string, string> = { "has come down": "Lower than before", "has been on the low side": "On the low side", "is easing down": "Easing down" };

export interface RowWords {
  name: string;
  value: string;
  second: string;
  spark: number[];
}

export function rowWords(data: HealthData, mid: string, today: string, line: OwnLine): RowWords | null {
  const def = metricDef(data, mid);
  if (!def) return null;
  const rows = rowsOf(data, mid);
  const last = rows[rows.length - 1];
  const daily = dailySeries(rows, mid === "bp" ? "bp_sys" : mid, def.agg, addDays(today, -59), today);
  const spark = (mid === "weight" || mid === "body_fat" ? ewma(daily, data.settings.smoothing) : daily).map((p) => p.v);
  if (!last) return { name: def.label, value: "", second: "Nothing yet", spark: [] };
  const day = last.at.slice(0, 10);
  if (seldom(def)) {
    const now = def.agg === "sum" ? (dailySeries(rows, mid, "sum", day, day)[0]?.v ?? 0) : null;
    return { name: def.label, value: now === null ? valueOf(data, def, last) : fmtMetric(def, now, data.settings), second: ago(day, today), spark };
  }
  const l = look(data, mid, today, line);
  let second = ago(day, today);
  if (l.state === "few") second = `Needs ${l.more} more day${l.more === 1 ? "" : "s"}`;
  else if (l.state === "ok") {
    if ((mid === "weight" || mid === "body_fat") && l.change !== undefined) {
      const by = Math.abs(rateToDisplay(l.change, def.dim, data.settings));
      second = l.level ? `${l.change < 0 ? "Down" : "Up"} ${fmtNumber(by, 1)} ${unitLabel(def, data.settings)} this month` : "Steady this month";
    } else second = SHORT[l.say] ?? cap(l.say.replace(/^(?:is|are|has lately been|has been|has) /, "").replace(/, but still/, ", still"));
  }
  return { name: def.label, value: shownValue(data, def, l, last), second, spark };
}

/** The sentence above its chart. */
export function explain(data: HealthData, mid: string, today: string, line: OwnLine): string {
  const def = metricDef(data, mid);
  if (!def) return "";
  const s = data.settings;
  const rows = rowsOf(data, mid);
  if (!rows.length) return mid === "bp" ? `${cap(line.words)} is under ${line.sys}/${line.dia}, for readings taken at home.` : "";
  const last = rows[rows.length - 1];
  const l = look(data, mid, today, line);
  const month = dailySeries(rows, mid === "bp" ? "bp_sys" : mid, def.agg, addDays(today, -29), today);
  const say: string[] = [];
  const show = (v: number) => (def.id === "steps" ? (Math.round(v / 100) * 100).toLocaleString() : fmtMetric(def, v, s));

  if (l.state === "few") {
    say.push(
      mid === "bp"
        ? `The last was ${valueOf(data, def, last)}. ${l.more} more day${l.more === 1 ? "" : "s"} with a reading, and this can say what's usual for you.`
        : "",
    );
  } else if (l.state === "old") say.push(`The last was ${dayWords(l.last, today)}.`);

  if (mid === "weight" || mid === "body_fat") {
    if (l.state === "ok") {
      say.push(mid === "weight" ? `The line is smoothed, because one morning can be ${s.weight_unit === "lb" ? "a pound" : "half a kilo"} out either way.` : "The line is smoothed, because one reading can be a percent or two out.");
      if (l.level === 2) say.push("That's quicker than usual. If you didn't mean it to be, tell your doctor.");
    }
  } else if (mid === "bp") {
    if (l.state === "ok") {
      const n = rows.filter((r) => r.at.slice(0, 10) >= addDays(today, -29)).length;
      say.push(`Your usual, from the last ${l.days} days with a reading${n > (l.days ?? 0) ? `. There are ${n} readings this month` : ""}.`);
      say.push(`${cap(line.words)} is under ${line.sys}/${line.dia}${line.own ? "" : ", for readings taken at home"}.`);
      say.push(l.over ? "It's worth showing your doctor." : l.say === "has been on the low side" ? "If you get dizzy or faint, tell your doctor." : "The average matters more than any one reading.");
    } else say.push(`${cap(line.words)} is under ${line.sys}/${line.dia}, for readings taken at home.`);
  } else if (mid === "sleep") {
    const band = sleepBand(data, today);
    if (band) say.push(`Most adults do well on seven to ${band[1] === 8 ? "eight" : "nine"} hours.`);
  } else if (mid === "mood") say.push("One tap a day, shared with your Journal, so you only say it once.");
  else if (mid === "steps") {
    if (l.state === "ok") say.push(`Usually ${show(l.avg ?? 0)} a day this past week.${month.length >= 10 ? ` Over the last month it's ${show(mean(month.map((p) => p.v)))}.` : ""}`);
  } else if (mid === "resting_hr") {
    if (l.state === "ok") say.push(`Usually ${show(l.avg ?? 0)} this past week.`);
    say.push("For most adults at rest it's between 60 and 100, and lower if you're fit.");
  } else if (mid === "spo2") {
    say.push("95% or more is usual for most people. A finger or a watch can be a few points out.");
  } else if (mid in NIGHTLY) {
    const u = usualOf(data, mid, last.at.slice(0, 10));
    const n = (v: number) => fmtParts(def, v, s).value;
    if (u) say.push(mid === "skin" ? `Usually between ${n(u.low)} and ${n(u.high)}.` : `Usually ${n(u.low)} to ${n(u.high)}.`);
    say.push(NIGHTLY[mid].what);
  } else if (mid === "glucose") {
    if (l.state === "ok") say.push(`On average ${fmtMetric(def, l.avg, s)} this past week. What's usual depends on when you last ate.`);
    const g = goalFor(data, mid);
    if (g?.low != null && g.high != null) say.push(`The soft band is your own: ${fmtMetric(def, g.low, s)} to ${fmtMetric(def, g.high, s)}.`);
  } else if (seldom(def) && def.agg !== "sum") {
    const before = [...rows].reverse().find((r) => r.at.slice(0, 10) <= addDays(last.at.slice(0, 10), -21));
    const by = before && last.value !== null && before.value !== null ? rateToDisplay(last.value - before.value, def.dim, s) : null;
    if (before && by !== null) say.push(Math.abs(by) < 0.05 ? `The same as on ${dayWords(before.at.slice(0, 10), today)}.` : `${by < 0 ? "Down" : "Up"} ${fmtNumber(Math.abs(by), Math.max(1, displayDecimals(def, s)))}${unitLabel(def, s) ? ` ${unitLabel(def, s)}` : ""} since ${dayWords(before.at.slice(0, 10), today)}.`);
  } else if (mid === "exercise") {
    const week = rows.filter((r) => r.at.slice(0, 10) > addDays(today, -7));
    if (week.length) say.push(`${Math.round(week.reduce((a, r) => a + (r.value ?? 0), 0))} minutes in the last seven days.`);
  }

  const goal = goalFor(data, mid);
  if (goal?.target != null && mid !== "bp") {
    if (goal.direction === "daily") {
      const week = dailySeries(rows, mid, def.agg, addDays(today, -7), addDays(today, -1));
      const met = week.filter((p) => p.v >= (goal.target as number)).length;
      if (week.length >= 3) say.push(`Your goal of ${show(goal.target)}: ${met ? `${met} of the last ${week.length} days` : "not yet this past week"}.`);
    } else {
      const now = l.state === "ok" ? (l.trend ?? l.avg ?? 0) : (last.value ?? 0);
      const left = goal.direction === "down" ? now - goal.target : goal.target - now;
      const dp = Math.max(1, displayDecimals(def, s));
      const to = fmtNumber(toDisplay(goal.target, def.dim, s), dp);
      const by = fmtNumber(Math.abs(rateToDisplay(left, def.dim, s)), dp);
      say.push(left <= 0 || by === "0" ? `You've reached your goal of ${to}.` : `About ${by} ${unitLabel(def, s)} to your goal of ${to}.`);
    }
  }
  return say.filter(Boolean).join(" ");
}

/** What most adults do well on, for whoever it holds. */
export function sleepBand(data: HealthData, today: string): [number, number] | null {
  const age = ageYears(data.profile.birth_date, today);
  return age !== null && age < 18 ? null : [7, age !== null && age >= 65 ? 8 : 9];
}

/** "1h 05m deep, 1h 40m REM, 20m awake", of a night that has it. */
export function phases(r: Reading): string {
  const m = (min: number) => (min >= 60 ? fmtHours(min / 60) : `${Math.round(min)}m`);
  return [r.deep && `${m(r.deep)} deep`, r.rem && `${m(r.rem)} REM`, r.light && `${m(r.light)} light`, r.awake && `${m(r.awake)} awake`].filter(Boolean).join(", ");
}

/** The small line under a chart: "From your watch. Last night 1h 05m deep, …". */
export function whereFrom(data: HealthData, mid: string): string {
  const rows = rowsOf(data, mid);
  const last = rows[rows.length - 1];
  if (!last) return "";
  const from = fromWhere(data, last);
  const p = mid === "sleep" ? phases(last) : "";
  return [from && `${from}.`, p && `The last night: ${p}.`].filter(Boolean).join(" ");
}

// ------------------------------------------------------------------ charts

export interface ChartPoint {
  day: string;
  /** The top (blood pressure: the upper number), as shown. */
  v: number;
  lo?: number;
  /** "75.4", "128/82", "6h 25m". */
  says: string;
}

export interface ChartData {
  kind: "line" | "bars" | "range" | "dots";
  start: string;
  end: string;
  points: ChartPoint[];
  trend: DayValue[];
  goal?: { y: number; says: string };
  band?: [number, number];
  ticks?: { y: number; says: string }[];
  /** Where the scale has to begin and end whatever the numbers. */
  from?: number;
  to?: number;
  /** One mark for each week. */
  weekly: boolean;
}

export function chartOf(data: HealthData, mid: string, days: number, today: string, line: OwnLine): ChartData | null {
  const def = metricDef(data, mid);
  if (!def) return null;
  const s = data.settings;
  const start = addDays(today, -(days - 1));
  const rows = rowsOf(data, mid);
  const show = (v: number) => toDisplay(v, def.dim, s);
  const says = (v: number) => (def.id === "steps" ? Math.round(v).toLocaleString() : def.kind === "scale" ? (SCALE_WORDS[Math.round(v) - 1] ?? "") : def.id === "sleep" ? fmtHours(v) : fmtNumber(show(v), Math.max(displayDecimals(def, s), def.agg === "sum" ? 0 : 1)));
  const kind: ChartData["kind"] = def.kind === "bp" || mid === "heart" ? "range" : def.kind === "scale" || mid === "glucose" || mid === "temperature" || mid === "spo2" ? "dots" : def.agg === "sum" || mid === "steps" || (def.custom && def.agg === "max") ? "bars" : "line";
  const weekly = days > 100 && (kind === "bars" || kind === "range");
  const out: ChartData = { kind, start, end: today, points: [], trend: [], weekly };

  /** Weeks counted back from today, each at its middle day. */
  const byWeek = (pts: DayValue[]): DayValue[] => {
    const g = new Map<number, number[]>();
    for (const p of pts) {
      const w = Math.floor(daysBetween(p.day, today) / 7);
      g.set(w, [...(g.get(w) ?? []), p.v]);
    }
    return [...g].sort((a, b) => b[0] - a[0]).map(([w, v]) => ({ day: addDays(today, -Math.min(days - 1, w * 7 + (w ? 3 : 0))), v: mean(v) }));
  };

  if (kind === "range") {
    let hi: DayValue[];
    let lo: DayValue[];
    if (mid === "heart") {
      const inside = rows.filter((r) => r.at.slice(0, 10) >= start);
      hi = inside.map((r) => ({ day: r.at.slice(0, 10), v: r.high ?? (r.value as number) }));
      lo = inside.map((r) => ({ day: r.at.slice(0, 10), v: r.low ?? (r.value as number) }));
    } else {
      hi = dailySeries(rows, "bp_sys", "avg", start, today);
      lo = dailySeries(rows, "bp_dia", "avg", start, today);
      out.ticks = [line.sys, line.dia].map((y) => ({ y, says: String(y) }));
    }
    if (weekly) [hi, lo] = [byWeek(hi), byWeek(lo)];
    out.points = hi.map((p, i) => ({ day: p.day, v: p.v, lo: lo[i]?.v ?? p.v, says: mid === "bp" ? `${Math.round(p.v)}/${Math.round(lo[i]?.v ?? 0)}` : `${Math.round(lo[i]?.v ?? 0)} to ${Math.round(p.v)}` }));
    return out;
  }

  const daily = dailySeries(rows, mid, def.agg, start, today);
  if (kind === "dots" && def.kind !== "scale") {
    out.points = rows.filter((r) => r.value !== null && r.at.slice(0, 10) >= start && r.at.slice(0, 10) <= today).map((r) => ({ day: r.at.slice(0, 10), v: show(r.value as number), says: says(r.value as number) }));
  } else out.points = (weekly ? byWeek(daily) : daily).map((p) => ({ day: p.day, v: show(p.v), says: says(p.v) }));
  if (kind === "line") out.trend = ewma(dailySeries(rows, mid, def.agg, undefined, today), def.smooth ? s.smoothing : 0.3).filter((p) => p.day >= start).map((p) => ({ day: p.day, v: show(p.v) }));
  if (kind === "bars") out.from = 0;
  if (def.kind === "scale") {
    out.from = 1;
    out.to = 5;
    out.ticks = [1, 3, 5].map((y) => ({ y, says: SCALE_WORDS[y - 1] }));
  }
  if (mid === "sleep") {
    out.band = sleepBand(data, today) ?? undefined;
    if (out.band) out.ticks = out.band.map((y) => ({ y, says: `${y} h` }));
  }
  if (mid in NIGHTLY) {
    const u = usualOf(data, mid, addDays(today, 1));
    if (u) out.band = [show(u.low), show(u.high)];
  }
  const goal = goalFor(data, mid);
  if (goal?.low != null && goal.high != null) out.band = [show(goal.low), show(goal.high)];
  else if (goal?.target != null && mid !== "sleep") out.goal = { y: show(goal.target), says: says(goal.target) };
  return out;
}

/** A test's name in the middle of a sentence: "ferritin", but "LDL cholesterol" and "HbA1c". */
export const midName = (name: string) => (/^[A-ZÀ-Þ][a-zß-ÿ]{3,}(\s|$)/.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name);
