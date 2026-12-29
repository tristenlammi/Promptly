import { addDays } from "@/items/ui/format";

import type { Country, OwnLine } from "./lines";
import { lineFor } from "./lines";
import { bpCategory, dailySeries, ewma, glucoseBand, metricDef, type DayValue } from "./metrics";
import type { HealthData } from "./types";
import { rowsOf } from "./watch";

/*
 * One sentence on how somebody is going, by fixed rules: the same numbers
 * always give the same words, and it works without a connection. The rules and
 * their reasons are in backend/app/items/kinds/health/how.py; this says
 * exactly the same, and ``how.test.ts`` holds both to one table of cases.
 */

const SPAN = 35;
const RECENT = 7;
const ENOUGH = 7;
const BP_DAYS = 4;
const OLD = 14;
const MOST = 3;

export const WORDS: Record<string, string> = {
  weight: "weight", body_fat: "body fat", bp: "blood pressure", sleep: "sleep", mood: "mood", energy: "energy", steps: "steps",
  resting_hr: "resting heart rate", glucose: "blood glucose", spo2: "blood oxygen", temperature: "temperature",
};

const RED_FLAGS = [
  "chest pain", "chest tightness", "crushing", "stroke", "face droop", "slurred", "can't speak", "one side", "numb", "weakness on", "suicid",
  "kill myself", "self harm", "self-harm", "overdose", "can't breathe", "cannot breathe", "short of breath", "anaphyla", "throat swelling",
  "unconscious", "fainted", "seizure", "worst headache", "coughing blood", "vomiting blood",
];

export function redFlags(text: string): boolean {
  const t = text.toLowerCase().replace(/’/g, "'");
  return RED_FLAGS.some((w) => t.includes(w));
}

/** What there's a real warning about right now: metric ids, or "symptom:<name>". */
export function urgent(data: HealthData, now: string): string[] {
  const out: string[] = [];
  const today = now.slice(0, 10);
  // Not from a watch's days: only readings, the newest of its kind.
  const last = (metric: string) => data.readings.reduce<HealthData["readings"][number] | null>((a, r) => (r.metric === metric && (!a || r.at >= a.at) ? r : a), null);
  const bp = last("bp");
  if (bp && new Date(now).getTime() - new Date(bp.at).getTime() <= 86_400_000 && bpCategory(bp.sys, bp.dia)?.id === "crisis") out.push("bp");
  const g = last("glucose");
  if (g && g.at.slice(0, 10) === today && g.value !== null && ["very_low", "low", "very_high"].includes(glucoseBand(g.value, g.context, data.settings.glucose_unit).id)) out.push("glucose");
  const ox = last("spo2");
  if (ox && ox.at.slice(0, 10) === today && ox.value !== null && !ox.src && ox.value <= 92.5) out.push("spo2");
  const t = last("temperature");
  if (t && t.at.slice(0, 10) === today && t.value !== null && (t.value >= 39.5 || t.value < 35)) out.push("temperature");
  const s = data.symptoms.find((x) => x.at.slice(0, 10) === today && redFlags(`${x.name} ${x.note} ${x.tags.join(" ")}`));
  if (s) out.push(`symptom:${s.name}`);
  return out;
}

export type Look =
  | { state: "none" }
  | { state: "old"; last: string }
  | { state: "few"; more: number }
  | {
      state: "ok";
      /** 0 steady, 1 changed, 2 worth knowing. */
      level: 0 | 1 | 2;
      /** The rest of the sentence, after its name. */
      say: string;
      avg?: number;
      was?: number;
      sys?: number;
      dia?: number;
      days?: number;
      over?: boolean;
      change?: number;
      trend?: number;
    };

const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const middle = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const n = s.length >> 1;
  return s.length % 2 ? s[n] : (s[n - 1] + s[n]) / 2;
};
const shown = (v: number) => Math.trunc(v + 0.5);

/** What the numbers of one thing did. */
export function look(data: HealthData, mid: string, day: string, line: OwnLine): Look {
  const today = mid === "steps" ? addDays(day, -1) : day; // today isn't over: only whole days are compared
  const def = metricDef(data, mid);
  const all = rowsOf(data, mid);
  const whole = dailySeries(all, mid === "bp" ? "bp_sys" : mid, def?.agg ?? "avg");
  if (!whole.length) return { state: "none" };
  const d = (n: number) => addDays(today, -n);
  const lastDay = whole[whole.length - 1].day;
  if (lastDay < d(OLD)) return { state: "old", last: lastDay };
  const span = whole.filter((p) => p.day >= d(SPAN - 1) && p.day <= today);
  const recent = span.filter((p) => p.day > d(RECENT)).map((p) => p.v);
  const before = span.filter((p) => p.day <= d(RECENT)).map((p) => p.v);

  if (mid === "bp") {
    const dias = new Map(dailySeries(all, "bp_dia", "avg").map((p) => [p.day, p.v]));
    const days = span.slice(-RECENT);
    if (days.length < BP_DAYS) return { state: "few", more: BP_DAYS - days.length };
    const a = shown(avg(days.map((p) => p.v)));
    const b = shown(avg(days.map((p) => dias.get(p.day) ?? 0)));
    const earlier = span.slice(0, -RECENT).map((p) => p.v);
    const move = earlier.length >= BP_DAYS ? a - avg(earlier) : 0;
    const out = { state: "ok" as const, sys: a, dia: b, days: days.length };
    if (a >= line.sys || b >= line.dia)
      return { ...out, level: 2, say: move <= -7 ? `is coming down, but still over ${line.words}` : `has lately been over ${line.words}`, over: true };
    if (a < 90 || b < 60) return { ...out, level: 1, say: "has been on the low side" };
    if (move >= 7) return { ...out, level: 1, say: "is a little higher than before" };
    if (move <= -7) return { ...out, level: 1, say: "has come down" };
    return { ...out, level: 0, say: "is steady" };
  }

  const more = Math.max(ENOUGH - span.length, 3 - recent.length, 4 - before.length);
  if (more > 0) return { state: "few", more };
  const now = avg(recent);
  const was = avg(before);
  const out = { state: "ok" as const, avg: now, was };
  const steady: Look = { ...out, level: 0, say: "is steady" };

  if (mid === "weight" || mid === "body_fat") {
    const trend = ewma(whole.filter((p) => p.day <= today), data.settings.smoothing);
    const start = [...trend].reverse().find((p) => p.day <= d(28)) ?? (trend.find((p) => p.day > d(28)) as DayValue);
    const t0 = start.v;
    const t1 = trend[trend.length - 1].v;
    const part = (100 * (t1 - t0)) / t0;
    const o = { ...out, change: t1 - t0, trend: t1 };
    // One odd morning on the scale moves the trend a little. It's only said
    // when the usual day moved the same way.
    const usual = (100 * (middle(recent) - middle(before))) / middle(before);
    if (part * usual <= 0 || Math.abs(usual) < Math.abs(part) / 5) return { ...o, level: 0, say: "is steady" };
    if (mid === "weight" && part <= -4) return { ...o, level: 2, say: "is going down fast" };
    if (mid === "weight" && part >= 4) return { ...o, level: 2, say: "is going up fast" };
    const edge = mid === "weight" ? 0.5 : 3;
    if (part <= -edge) return { ...o, level: 1, say: "is easing down" };
    if (part >= edge) return { ...o, level: 1, say: "is creeping up" };
    return { ...o, level: 0, say: "is steady" };
  }
  if (mid === "sleep") {
    if (now < 6) return { ...out, level: 2, say: "has been under six hours a night this week" };
    if (now - was <= -0.5) return { ...out, level: 1, say: "has been shorter this week" };
    if (now - was >= 0.5) return { ...out, level: 1, say: "has been longer this week" };
    return steady;
  }
  if (mid === "mood" || mid === "energy") {
    if (now <= 2) return { ...out, level: 2, say: "has been low this week" };
    if (now - was <= -0.7) return { ...out, level: 1, say: "has been lower this week" };
    if (now - was >= 0.7) return { ...out, level: 1, say: "has been better this week" };
    return steady;
  }
  if (mid === "steps") {
    if (now <= was * 0.8) return { ...out, level: 1, say: "are down this week" };
    if (now >= was * 1.2) return { ...out, level: 1, say: "are up this week" };
    return { ...out, level: 0, say: "are steady" };
  }
  if (mid === "resting_hr") {
    if (now > 100) return { ...out, level: 2, say: "has been over 100 this week" };
    if (now - was >= 5) return { ...out, level: 1, say: "is higher this week" };
    if (now - was <= -5) return { ...out, level: 1, say: "is lower this week" };
    return steady;
  }
  if (mid === "glucose") {
    const bands = data.readings.filter((r) => r.metric === "glucose" && r.value !== null && r.at.slice(0, 10) > d(RECENT) && r.at.slice(0, 10) <= today).map((r) => glucoseBand(r.value as number, r.context, data.settings.glucose_unit).id);
    if (bands.some((b) => b === "low" || b === "very_low")) return { ...out, level: 2, say: "has been low at times this week" };
    if (bands.includes("very_high")) return { ...out, level: 2, say: "has been very high at times this week" };
    if (now - was >= 1) return { ...out, level: 1, say: "is higher this week" };
    if (now - was <= -1) return { ...out, level: 1, say: "is lower this week" };
    return steady;
  }
  if (mid === "spo2" && now < 95) return { ...out, level: 2, say: "has been a little low this week" };
  return steady;
}

export interface Part {
  t: string;
  /** The metric whose chart this word opens. */
  m?: string;
}

export interface How {
  /** ``warn``: a real warning stands above. ``little``: not enough to go by. */
  tone: "warn" | "know" | "calm" | "little";
  parts: Part[];
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const MONTHS = "January,February,March,April,May,June,July,August,September,October,November,December".split(",");
const dayWords = (day: string, today: string) => `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]}${day.slice(0, 4) === today.slice(0, 4) ? "" : ` ${Number(day.slice(0, 4))}`}`;
const named = (m: string, first = false): Part => ({ t: first ? cap(WORDS[m]) : WORDS[m], m });

function and(names: Part[]): Part[] {
  return names.flatMap((n, i) => (i ? [{ t: i === names.length - 1 ? " and " : ", " }, n] : [n]));
}

export function how(data: HealthData, now: string, country: Country): How {
  const today = now.slice(0, 10);
  const warn = urgent(data, now);
  if (warn.length) return { tone: "warn", parts: [{ t: "First, the warning above. It’s about your " }, ...and(warn.map((m) => (WORDS[m] ? named(m) : { t: m.slice(m.indexOf(":") + 1).toLowerCase() }))), { t: "." }] };

  const line = lineFor(data, country, today);
  const looks = new Map<string, Look>();
  for (const m of data.settings.today_tiles) if (WORDS[m] && m !== "temperature") looks.set(m, look(data, m, today, line));
  const said = [...looks].filter((x): x is [string, Look & { state: "ok" }] => x[1].state === "ok");
  if (!said.length) {
    const few = [...looks].filter((x): x is [string, Look & { state: "few" }] => x[1].state === "few").sort((a, b) => a[1].more - b[1].more)[0];
    if (few) {
      const [m, { more }] = few;
      return { tone: "little", parts: [{ t: "Not enough yet to say how you’re going. " }, named(m, true), { t: ` ${m === "steps" ? "need" : "needs"} ${more} more day${more === 1 ? "" : "s"}.` }] };
    }
    const old = [...looks].filter((x): x is [string, Look & { state: "old" }] => x[1].state === "old").sort((a, b) => (a[1].last < b[1].last ? 1 : a[1].last > b[1].last ? -1 : 0))[0];
    if (old) return { tone: "little", parts: [{ t: "It’s been a while. The last thing you wrote down was your " }, named(old[0]), { t: `, on ${dayWords(old[1].last, today)}.` }] };
    return { tone: "little", parts: [{ t: "Write down a few things, and this tells you how you’re going." }] };
  }

  const at = (level: number) => said.filter((x) => x[1].level === level);
  const know = at(2).slice(0, MOST);
  const changed = at(1).slice(0, MOST - know.length);
  const steady = at(0).slice(0, MOST - know.length - changed.length);
  const sentences: Part[][] = know.map(([m, l]) => [named(m, true), { t: ` ${l.say}.` }]);
  const together = steady.length > 1 ? steady : [];
  const rest = together.length ? changed : said.filter((x) => changed.includes(x) || steady.includes(x));
  for (let i = 0; i < rest.length; i += 2) {
    const [a, b] = [rest[i], rest[i + 1]];
    const s: Part[] = [named(a[0], true), { t: ` ${a[1].say}` }];
    if (b) s.push({ t: ", and " }, named(b[0]), { t: ` ${b[1].say}` });
    sentences.push([...s, { t: "." }]);
  }
  if (together.length) sentences.push([...and(together.map(([m], i) => named(m, i === 0))), { t: know.length || changed.length || together.length > 2 ? " are steady." : " are both steady." }]);
  return { tone: know.length ? "know" : "calm", parts: sentences.flatMap((s, i) => (i ? [{ t: " " }, ...s] : s)) };
}
