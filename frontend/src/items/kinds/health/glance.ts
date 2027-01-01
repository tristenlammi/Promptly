import { addDays, daysBetween, parseDay } from "@/items/ui/format";

import type { OwnLine } from "./lines";
import { dailySeries, displayDecimals, fmtHours, fmtMetric, fmtNumber, goalFor, metricDef, rateToDisplay, unitLabel, type MetricDef } from "./metrics";
import { ago, dayWords, NIGHTLY, rowWords, usualOf, valueOf } from "./say";
import type { HealthData, Reading } from "./types";
import { allRows, rowsOf } from "./watch";

/*
 * Now at a glance: what the last night and today were, and the week they
 * stand in. An average is only ever said once there's enough for one; until
 * then this says nothing about it. An empty day is just an empty day.
 */

/** Whose colour a number wears: the same everywhere on the page (page.css). */
export function hueOf(mid: string): "sleep" | "move" | "body" | "heart" | "none" {
  if (mid === "sleep" || mid === "breathing" || mid === "skin") return "sleep";
  if (mid === "steps" || mid === "exercise") return "move";
  if (["weight", "body_fat", "waist", "hip", "chest", "arm", "thigh"].includes(mid)) return "body";
  if (["resting_hr", "heart", "hrv", "bp", "spo2"].includes(mid)) return "heart";
  return "none";
}

// ------------------------------------------------------------ what's on the page

/** Everything that stands on the page, in its order: what they chose, then whatever else there's something of. */
export function shownTiles(data: HealthData, today: string, macros: boolean): string[] {
  const can = (m: string) => !!metricDef(data, m) && !(m === "water" && macros);
  const { today_tiles: chosen, hidden_tiles: hidden = [] } = data.settings;
  const rows = allRows(data);
  const since = addDays(today, -400);
  return [...chosen.filter(can), ...Object.keys(rows).filter((m) => !chosen.includes(m) && !hidden.includes(m) && can(m) && rows[m].length > 0 && rows[m][rows[m].length - 1].at.slice(0, 10) >= since)];
}

/** On the page, or off it. What's off is still kept, and still counts. */
export function putTile(data: HealthData, id: string, on: boolean) {
  const s = data.settings;
  const hidden = (s.hidden_tiles ?? []).filter((m) => m !== id);
  s.hidden_tiles = on ? hidden : [...hidden, id].slice(-60);
  const chosen = s.today_tiles.filter((m) => m !== id);
  s.today_tiles = on && chosen.length < 24 ? [...chosen, id] : chosen;
}

/** One place up (-1) or down (1). Whatever wasn't chosen comes along as far as it has to, so that the order holds. */
export function moveTile(data: HealthData, id: string, by: number, today: string, macros: boolean) {
  const shown = shownTiles(data, today, macros);
  const i = shown.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= shown.length || Math.max(i, j) >= 24) return;
  const chosen = data.settings.today_tiles;
  const n = Math.max(i, j, shown.filter((m) => chosen.includes(m)).length - 1) + 1;
  [shown[i], shown[j]] = [shown[j], shown[i]];
  data.settings.today_tiles = [...shown.slice(0, n), ...chosen.filter((m) => !shown.includes(m))].slice(0, 24);
}

const hours = (from: string, to: string) => (new Date(to).getTime() - new Date(from).getTime()) / 3_600_000;

export interface Night {
  day: string;
  /** Everything slept that day, in hours. */
  h: number;
  /** The long one of that day, with its times if they're known. */
  main: Reading;
}

/** Not the nap after lunch. Somebody who works nights sleeps by day: long is long. (backend: nights.py) */
const ofTheNight = (r: Reading) => !r.bed || Number(r.at.slice(11, 13)) < 15 || (r.value ?? 0) >= 4;

/** The days a night was recorded for, the oldest first. One that isn't there isn't a bad one: it's not known. */
export function nightDays(data: HealthData, today: string): string[] {
  return [...new Set(rowsOf(data, "sleep").filter((r) => r.value && r.at.slice(0, 10) <= today && ofTheNight(r)).map((r) => r.at.slice(0, 10)))];
}

/** The night they woke up from on ``day``. */
export function nightOf(data: HealthData, day: string, today: string): (Night & { name: string }) | null {
  const that = rowsOf(data, "sleep").filter((r) => r.value && r.at.slice(0, 10) === day && ofTheNight(r));
  if (!that.length) return null;
  const main = that.reduce((a, r) => ((r.value ?? 0) > (a.value ?? 0) ? r : a));
  const name = day === today ? "Last night" : day === addDays(today, -1) ? "The night before last" : weekdayWords(day, today);
  return { day, h: that.reduce((a, r) => a + (r.value ?? 0), 0), main, name };
}

/** "Monday 28 December", with its year when that isn't clear. */
export const weekdayWords = (day: string, today: string) => `${parseDay(day).toLocaleDateString("en-GB", { weekday: "long" })} ${dayWords(day, today)}`;

/** The newest night, when it's a recent one: "Last night", else "The night before last". */
export function lastNight(data: HealthData, today: string): (Night & { name: string }) | null {
  const day = nightDays(data, today).pop();
  return day && day >= addDays(today, -1) ? nightOf(data, day, today) : null;
}

const PHASES = ["deep", "rem", "light", "awake"] as const;
const PHASE_NAME = { deep: "Deep", rem: "REM", light: "Light", awake: "Awake" };
/** Deep, REM, light and awake in minutes, for a night that has them. */
export function phasesOf(r: Reading): { id: (typeof PHASES)[number]; name: string; min: number }[] {
  if (!r.deep && !r.rem && !r.light) return [];
  return PHASES.map((id) => ({ id, name: PHASE_NAME[id], min: r[id] ?? 0 })).filter((p) => p.min > 0);
}
export const minutes = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m` : `${Math.round(m)}m`);

/** One stretch of sleep on the clock: hours from midnight, before it below nought. */
export interface Span {
  day: string;
  from: number;
  to: number;
}

/** The nights of the last ``days`` days, hung on the clock; null when too few have their times. */
export function spansOf(data: HealthData, days: number, today: string): { spans: Span[]; top: number; bottom: number } | null {
  const start = addDays(today, -(days - 1));
  const rows = rowsOf(data, "sleep").filter((r) => r.value !== null && r.at.slice(0, 10) >= start && r.at.slice(0, 10) <= today);
  const spans = rows.flatMap((r): Span[] => {
    if (!r.bed) return [];
    const long = hours(r.bed, r.at);
    if (!(long > 0) || long > 24) return [];
    const to = Number(r.at.slice(11, 13)) + Number(r.at.slice(14, 16)) / 60;
    return [{ day: r.at.slice(0, 10), from: to - long, to }];
  });
  if (!spans.length || spans.length < rows.length * 0.7) return null;
  // Whole hours around them, in steps of three.
  const top = Math.floor(Math.min(...spans.map((s) => s.from)));
  const bottom = Math.ceil(Math.max(...spans.map((s) => s.to)));
  return { spans, top, bottom };
}

/** "Usually 7h 06m. You turn in about 40 minutes later at the weekend." */
export function sleepWords(data: HealthData, today: string): string {
  const start = addDays(today, -29);
  const nights = dailySeries(rowsOf(data, "sleep"), "sleep", "sum", start, today);
  if (nights.length < 7) return "";
  const def = metricDef(data, "sleep") as MetricDef;
  const out = [`Usually ${fmtMetric(def, nights.reduce((a, n) => a + n.v, 0) / nights.length, data.settings)}.`];
  const spans = spansOf(data, 30, today)?.spans.filter((s) => s.to - s.from >= 3) ?? [];
  // The nights to Saturday and to Sunday against the others.
  const [end, week] = [true, false].map((we) => spans.filter((s) => [0, 6].includes(parseDay(s.day).getDay()) === we).map((s) => s.from));
  if (end.length >= 4 && week.length >= 8) {
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
    const later = Math.round(((mean(end) - mean(week)) * 60) / 5) * 5;
    if (Math.abs(later) >= 20 && Math.abs(later) <= 240) out.push(`You turn in about ${later >= 0 ? minutesWords(later) : minutesWords(-later)} ${later > 0 ? "later" : "earlier"} at the weekend.`);
  }
  return out.join(" ");
}
const minutesWords = (m: number) => (m < 60 ? `${m} minutes` : m === 60 ? "an hour" : minutes(m));

export interface Day {
  day: string;
  v: number | null;
  lo?: number;
  hi?: number;
}

/** The seven days to today, each in its place, with or without a number. */
export function week(data: HealthData, mid: string, today: string): Day[] {
  const def = metricDef(data, mid);
  const start = addDays(today, -6);
  const rows = rowsOf(data, mid);
  const by = new Map(def ? dailySeries(rows, mid === "bp" ? "bp_sys" : mid, def.agg, start, today).map((p) => [p.day, p.v]) : []);
  const low = mid === "bp" ? new Map(dailySeries(rows, "bp_dia", "avg", start, today).map((p) => [p.day, p.v])) : null;
  // At rest, and from the lowest to the highest of that day.
  const heart = mid === "resting_hr" || mid === "heart" ? new Map(rowsOf(data, "heart").map((r) => [r.at.slice(0, 10), r])) : null;
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(start, i);
    const h = heart?.get(day);
    const v = by.get(day) ?? null;
    return { day, v, ...(low?.has(day) && v !== null ? { lo: low.get(day), hi: v } : h?.low != null && h.high != null ? { lo: h.low, hi: h.high } : {}) };
  });
}

/** What one day was worth, in words: "4,210", "82.4 kg", "Good", "128/82". */
export function dayValue(data: HealthData, mid: string, day: string): string {
  const def = metricDef(data, mid);
  if (!def) return "";
  const of = rowsOf(data, mid).filter((r) => r.at.slice(0, 10) === day);
  const last = of[of.length - 1];
  if (!last) return "";
  if (mid === "steps") return Math.round(dailySeries(of, mid, def.agg)[0]?.v ?? 0).toLocaleString();
  if (def.agg === "sum" || (def.agg === "avg" && def.kind === "number")) {
    const v = dailySeries(of, mid, def.agg)[0]?.v;
    if (v !== undefined) return fmtMetric(def, v, data.settings);
  }
  return valueOf(data, def, last);
}

export interface Tile {
  name: string;
  value: string;
  second: string;
  /** The last day it has something for. */
  day: string;
}

const body = (def: MetricDef) => def.dim === "weight" || def.dim === "length" || def.id === "body_fat";

/** One thing in a tile: its newest number, and one quiet line that says something. */
export function tileOf(data: HealthData, mid: string, today: string, line: OwnLine): Tile | null {
  const def = metricDef(data, mid);
  const rows = rowsOf(data, mid);
  const last = rows[rows.length - 1];
  if (!def || !last) return null;
  const day = last.at.slice(0, 10);
  const out: Tile = { name: def.label, value: dayValue(data, mid, day), second: ago(day, today), day };
  if (mid === "sleep") {
    const n = nightOf(data, day, today);
    return { ...out, value: n ? fmtHours(n.h) : out.value, second: n && day >= addDays(today, -1) ? n.name : out.second };
  }
  if ((mid in NIGHTLY || mid === "resting_hr") && day >= addDays(today, -1)) {
    const v = dailySeries(rows, mid, def.agg, day, day)[0]?.v;
    const u = usualOf(data, mid, day);
    if (u && v !== undefined) {
      const by = Math.round(v - u.mean);
      if (mid === "resting_hr") return { ...out, second: Math.abs(by) < 2 ? "About your usual" : `${Math.abs(by)} ${by < 0 ? "less" : "more"} than usual` };
      const r = (x: number) => Math.round(x * 10 ** def.decimals);
      const where = r(v) < r(u.low) ? 0 : r(v) > r(u.high) ? 2 : 1;
      return { ...out, second: (mid === "skin" ? ["Cooler than your usual", "Close to your usual", "Warmer than your usual"] : ["Lower than your usual", "In your usual range", "Higher than your usual"])[where] };
    }
  }
  if (mid === "bp") {
    // One reading is only a number; with enough of them it's the usual one that counts.
    const w = rowWords(data, mid, today, line);
    if (w && !w.second.startsWith("Needs")) return { ...out, value: w.value, second: w.second };
    return out;
  }
  const goal = goalFor(data, mid);
  if (goal?.direction === "daily" && goal.target !== null && day === today) {
    const v = dailySeries(rows, mid, def.agg, day, day)[0]?.v ?? 0;
    const left = goal.target - v;
    return { ...out, second: left > 0 ? `${mid === "steps" ? Math.round(left).toLocaleString() : fmtMetric(def, left, data.settings)} to go` : "Goal reached" };
  }
  if (mid === "resting_hr") {
    const d = week(data, mid, today).find((x) => x.day === day);
    if (d?.lo !== undefined && d.hi !== undefined) return { ...out, second: `${Math.round(d.lo)} to ${Math.round(d.hi)} ${day === today ? "today" : ago(day, today).toLowerCase()}` };
  }
  if (body(def) && daysBetween(day, today) <= 1) {
    const daily = dailySeries(rows, mid, def.agg, undefined, day);
    const before = daily[daily.length - 2];
    if (before && daysBetween(before.day, day) <= 60) {
      const by = rateToDisplay(daily[daily.length - 1].v - before.v, def.dim, data.settings);
      const dp = Math.max(1, displayDecimals(def, data.settings));
      const when = daysBetween(before.day, today) === 1 ? "yesterday" : daysBetween(before.day, today) < 7 ? parseDay(before.day).toLocaleDateString("en-GB", { weekday: "long" }) : dayWords(before.day, today, true);
      const n = fmtNumber(Math.abs(by), dp);
      return { ...out, second: n === "0" ? `The same as ${when}` : `${n} ${unitLabel(def, data.settings)} ${by < 0 ? "less" : "more"} than ${when}` };
    }
  }
  return out;
}

/** The last few numbers with their days, for the small line: up to two months back. */
export function lineOf(data: HealthData, mid: string, today: string): { x: number; v: number }[] {
  const def = metricDef(data, mid);
  if (!def) return [];
  const pts = dailySeries(rowsOf(data, mid), mid === "bp" ? "bp_sys" : mid, def.agg, addDays(today, -59), today).slice(-14);
  if (pts.length < 2) return [];
  const first = pts[0].day;
  const span = Math.max(1, daysBetween(first, pts[pts.length - 1].day));
  return pts.map((p) => ({ x: daysBetween(first, p.day) / span, v: p.v }));
}
