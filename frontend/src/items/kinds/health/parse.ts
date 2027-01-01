import { addDays } from "@/items/ui/format";

import { allMetrics, fmtHours, fmtMetric, fromDisplay, LB_PER_KG, SCALE_WORDS, type MetricDef } from "./metrics";
import type { HealthData, Reading } from "./types";
import { momentAt } from "./zone";

/*
 * "75.4, slept 11 to 6:30": read by rules, on this device, at once. Each part
 * is understood whole or not at all. What isn't understood stays in ``rest``
 * (Ask can have a go at that), and what can't be true is said in ``wrong``.
 */

export interface Found {
  /** What it will say it saved: "75.4 kg". */
  said: string;
  metric?: string;
  reading?: Omit<Reading, "id">;
  symptom?: { name: string; severity: number | null; at: string };
  /** When not today. */
  day?: string;
}

export interface Understood {
  found: Found[];
  rest: string[];
  wrong: string[];
}

/** How bad, in words and as it's kept (1 to 10). */
export const HOW_BAD: { words: string; severity: number }[] = [
  { words: "A little", severity: 3 },
  { words: "Quite a bit", severity: 5 },
  { words: "A lot", severity: 8 },
];
export const howBad = (severity: number): string => (severity <= 3 ? "a little" : severity <= 6 ? "quite a bit" : "a lot");

export const COMMON_FEELINGS = ["Headache", "Back pain", "Tired", "Nausea"];
const FEELINGS = [...COMMON_FEELINGS, "Migraine", "Dizzy", "Stomach ache", "Sore throat", "Cough", "Cold", "Joint pain", "Neck pain", "Itchy", "Anxious", "Cramps", "Heartburn"];

const MOODS: Record<string, number> = { awful: 1, terrible: 1, low: 2, bad: 2, down: 2, sad: 2, okay: 3, ok: 3, fine: 3, alright: 3, good: 4, happy: 4, great: 5, amazing: 5, wonderful: 5 };
const NAMES: Record<string, string> = {
  "resting heart rate": "resting_hr", "resting hr": "resting_hr", "heart rate": "resting_hr", pulse: "resting_hr", hr: "resting_hr",
  glucose: "glucose", "blood glucose": "glucose", sugar: "glucose", "blood sugar": "glucose", bgl: "glucose",
  oxygen: "spo2", "blood oxygen": "spo2", spo2: "spo2", temp: "temperature", temperature: "temperature", fever: "temperature",
  "body fat": "body_fat", fat: "body_fat", step: "steps", hips: "hip", hip: "hip", weigh: "weight", weighed: "weight", "i weigh": "weight", "i weighed": "weight",
};
const UNITS: Record<string, [MetricDef["dim"], string]> = {
  kg: ["weight", "kg"], kgs: ["weight", "kg"], kilo: ["weight", "kg"], kilos: ["weight", "kg"], lb: ["weight", "lb"], lbs: ["weight", "lb"], pounds: ["weight", "lb"],
  cm: ["length", "cm"], in: ["length", "in"], inch: ["length", "in"], inches: ["length", "in"],
  mmol: ["glucose", "mmol"], "mmol/l": ["glucose", "mmol"], "mg/dl": ["glucose", "mgdl"], mgdl: ["glucose", "mgdl"],
  "°c": ["temp", "c"], c: ["temp", "c"], "°f": ["temp", "f"], f: ["temp", "f"], ml: ["water", "ml"], oz: ["water", "oz"],
};

const NUM = "\\d{1,6}(?:[.,]\\d{1,2})?";
const TIME = "(\\d{1,2})(?:[:.h](\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)?";
const num = (s: string) => Number(s.replace(",", "."));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pad = (n: number) => String(n).padStart(2, "0");

/** Minutes after midnight, or null when it isn't a time. */
function clock(h: string, m: string | undefined, half: string | undefined, evening: boolean): number | null {
  let hour = Number(h);
  const min = Number(m ?? 0);
  if (hour > 24 || min > 59) return null;
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half.startsWith("p") ? 12 : 0);
  } else if (evening && hour >= 6 && hour <= 12) hour = hour === 12 ? 0 : hour + 12; // "slept 11 to 6:30": eleven at night
  return ((hour % 24) * 60 + min) % 1440;
}
const hhmm = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

/** A night from ``bed`` to ``wake`` (minutes after midnight) that ended on ``day``. */
export function night(day: string, bed: number, wake: number): { bed: string; at: string; hours: number } {
  const at = momentAt(day, hhmm(wake));
  const from = momentAt(bed < wake ? day : addDays(day, -1), hhmm(bed));
  // From the moments themselves: a night the clocks change on is an hour longer or shorter.
  return { bed: from, at, hours: (new Date(at).getTime() - new Date(from).getTime()) / 3_600_000 };
}

const reading = (metric: string, at: string, patch: Partial<Reading>): Omit<Reading, "id"> => ({
  metric, at, value: null, sys: null, dia: null, pulse: null, arm: null, position: null, context: null, bed: null, quality: null, note: "", ...patch,
});

export function understand(text: string, data: HealthData, now: string, opts: { waterElsewhere?: boolean } = {}): Understood {
  const out: Understood = { found: [], rest: [], wrong: [] };
  const today = now.slice(0, 10);
  const s = data.settings;
  const metrics = allMetrics(data);
  const lastWeight = [...data.readings].reverse().find((r) => r.metric === "weight" && r.value !== null)?.value ?? null;

  const names = new Map<string, MetricDef>();
  for (const [n, id] of Object.entries(NAMES)) names.set(n, metrics.find((m) => m.id === id) as MetricDef);
  for (const m of metrics) if (m.kind === "number" || m.kind === "water" || m.kind === "scale") names.set(m.label.toLowerCase(), m);
  const known = [...names.keys()].sort((a, b) => b.length - a.length).map(esc).join("|");
  const said = new Map<string, string>();
  for (const f of FEELINGS) said.set(f.toLowerCase(), f);
  for (const x of data.symptoms) said.set(x.name.toLowerCase(), x.name);

  /** A number of some kind; ``unit`` as typed. */
  const number = (m: MetricDef, value: number, unit: string | undefined, at: string): Found | string => {
    const u = unit?.toLowerCase();
    let v: number;
    if (u && UNITS[u] && UNITS[u][0] === m.dim) {
      const key = { weight: "weight_unit", length: "length_unit", glucose: "glucose_unit", temp: "temp_unit", tempdiff: "temp_unit", water: "water_unit", none: "weight_unit" }[m.dim];
      v = fromDisplay(value, m.dim, { ...s, [key]: UNITS[u][1] });
    } else if (u && u !== m.unit.toLowerCase() && !(u === "%" && m.unit === "%") && u !== "bpm") return "?";
    else v = fromDisplay(value, m.dim, s);
    if (v < m.lo || v > m.hi) return `${value} can’t be right for ${m.label.toLowerCase()}.`;
    v = Math.round(v * 1e4) / 1e4;
    // Said back in the unit it was typed in.
    const words = u && UNITS[u] ? `${value} ${unit}` : m.id === "steps" ? v.toLocaleString() : fmtMetric(m, v, s);
    return { metric: m.id, reading: reading(m.id, at, { value: v }), said: m.id === "weight" ? words : `${m.label} ${words}` };
  };

  // "8,200" is one number, "75,4" is too, and "75.4,128/82" is two things.
  const typed = text.replace(/(?<![\d.])(\d{1,3}),(\d{3})(?![\d,]|\s*(?:\/|over))/g, "$1$2");
  for (const raw of typed.split(/\s*(?:,(?!\d)|,(?=\d{2,3}\s*\/)|;|\n|\s(?:and|then)\s|\s\+\s)\s*/i)) {
    let t = raw.trim().toLowerCase().replace(/[.!]+$/, "").replace(/\s+/g, " ");
    if (!t) continue;
    let day = today;
    let at: string | null = null;
    // When: "yesterday", "this morning", "at 7:30". Anything else is now.
    t = t.replace(/^yesterday\b[: ]*|\s*\byesterday$/, () => ((day = addDays(today, -1)), "")).trim();
    t = t.replace(/^(?:today|just now|now)\b[: ]*|\s*\b(?:today|just now|now)$/, "").trim();
    const lastNight = /(?:^last night\b[: ]*)|(?:\s*\blast night$)/;
    t = t.replace(lastNight, "").trim();
    const tm = t.match(new RegExp(`\\s*\\bat ${TIME}$`));
    const isSleep = /\b(?:slept|sleep|asleep|nap|napped)\b/.test(t);
    if (tm && !isSleep) {
      const c = clock(tm[1], tm[2], tm[3], false);
      if (c !== null) {
        at = momentAt(day, hhmm(c));
        t = t.slice(0, tm.index).trim();
      }
    } else if (/(?:^|\s)this morning$/.test(t) && !isSleep) {
      t = t.replace(/\s*this morning$/, "");
      const eight = momentAt(today, "08:00");
      at = new Date(eight) < new Date(now) ? eight : now;
    } else t = t.replace(/\s*this morning$/, "");
    if (at && new Date(at) > new Date(now)) {
      out.wrong.push(`${raw.trim()}: that’s still to come.`);
      continue;
    }
    const when = at ?? (day === today ? now : momentAt(day, now.slice(11, 16)));
    const put = (f: Found | string) => {
      if (f === "?") out.rest.push(raw.trim());
      else if (typeof f === "string") out.wrong.push(f);
      else out.found.push(day === today ? f : { ...f, day });
    };
    let m: RegExpMatchArray | null;

    if ((m = t.match(/^(?:bp|blood pressure|my blood pressure(?: was| is)?)?:?\s*(\d{2,3})\s*(?:\/|over)\s*(\d{2,3})(?:\s*(?:,|with)?\s*(?:(?:pulse|hr|p)\s*)?(\d{2,3}))?$/))) {
      const [sys, dia, pulse] = [Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null];
      const ok = sys > dia && sys >= 40 && sys <= 320 && dia >= 20 && dia <= 220 && (pulse === null || (pulse >= 20 && pulse <= 260));
      put(ok ? { metric: "bp", reading: reading("bp", when, { sys, dia, pulse }), said: `${sys}/${dia}${pulse ? `, pulse ${pulse}` : ""}` } : `${sys}/${dia} can’t be right for blood pressure.`);
    } else if ((m = t.match(new RegExp(`^(?:i )?(slept|sleep|asleep|nap|napped)(?: from)?:? ${TIME}\\s*(?:to|till|until|-|–)\\s*${TIME}$`)))) {
      const nap = m[1].startsWith("nap");
      let bed = clock(m[2], m[3], m[4], !nap);
      let wake = clock(m[5], m[6], m[7], false);
      if (nap && bed !== null && wake !== null && !m[4] && !m[7] && bed < 7 * 60 + 1 && wake <= 8 * 60) [bed, wake] = [bed + 720, wake + 720];
      let n = bed === null || wake === null ? null : night(day, bed, wake);
      // Said before that time of today: it's the night before.
      if (n && bed !== null && wake !== null && day === today && new Date(n.at) > new Date(now)) {
        day = addDays(today, -1);
        n = night(day, bed, wake);
      }
      if (!n || n.hours <= 0 || n.hours > 18) put(`${raw.trim()}: check the times.`);
      else if (new Date(n.at) > new Date(now)) put(`${raw.trim()}: that’s still to come.`);
      else put({ metric: "sleep", reading: reading("sleep", n.at, { bed: n.bed, value: Math.round(n.hours * 100) / 100 }), said: `Slept ${n.bed.slice(11, 16)} to ${n.at.slice(11, 16)}, ${fmtHours(n.hours)}` });
    } else if ((m = t.match(/^(?:i )?(?:slept|sleep):? (?:for )?(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:h|hours?|hrs?)?(?:\s*(\d{1,2})\s*(?:m|min|minutes)?)?$/)) || (m = t.match(/^(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:h|hours?|hrs?)(?: of)? sleep$/))) {
      const h = num(m[1]) + Number(m[2] ?? 0) / 60;
      put(h > 0 && h <= 18 ? { metric: "sleep", reading: reading("sleep", when, { value: Math.round(h * 100) / 100 }), said: `Slept ${fmtHours(h)}` } : `${m[1]} hours can’t be right for sleep.`);
    } else if ((m = t.match(/^(mood|energy|feeling|felt|i feel|i felt|i'm feeling)?:?\s*([a-z]+|[1-5](?:\s*\/\s*5)?)$/)) && (MOODS[m[2]] || (/^\d/.test(m[2]) && /^(mood|energy)$/.test(m[1] ?? ""))) && (m[1] || !/^(ok|low|down|fine|bad)$/.test(m[2]))) {
      const v = MOODS[m[2]] ?? Number(m[2][0]);
      const id = m[1] === "energy" ? "energy" : "mood";
      put({ metric: id, reading: reading(id, when, { value: v }), said: `${id === "mood" ? "Mood" : "Energy"} ${SCALE_WORDS[v - 1].toLowerCase()}` });
    } else if ((m = t.match(/^(\d{1,2})\s*st(?:one)?\s*(?:(\d{1,2}(?:\.\d)?)\s*(?:lb|lbs|pounds)?)?$/)) && Number(m[2] ?? 0) < 14) {
      const w = names.get("weight") as MetricDef;
      const got = number(w, (Number(m[1]) * 14 + Number(m[2] ?? 0)) / LB_PER_KG, "kg", when);
      put(typeof got === "string" ? got : { ...got, said: raw.trim() });
    } else if ((m = t.match(new RegExp(`^(?:my )?(${known})(?: is| was| of)?:?\\s*(${NUM})\\s*([a-z°%/]+)?$`))) || (m = t.match(new RegExp(`^(${NUM})\\s*(${known})$`)))) {
      const [name, value, unit] = names.has(m[1]) ? [m[1], m[2], m[3]] : [m[2], m[1], undefined];
      const def = names.get(name) as MetricDef;
      if (def.id === "water" && opts.waterElsewhere) put("Water is in Macros now.");
      else put(number(def, def.id === "steps" ? Math.round(num(value)) : num(value), unit, when));
    } else if ((m = t.match(new RegExp(`^(${NUM})\\s*([a-z°%/]+)?$`)))) {
      // Only a number: a weight, when it can be theirs.
      const def = names.get("weight") as MetricDef;
      const unit = m[2];
      const isWeight = unit && UNITS[unit]?.[0] === "weight";
      const kg = isWeight || !unit ? (typeof unit === "string" ? (UNITS[unit][1] === "lb" ? num(m[1]) / LB_PER_KG : num(m[1])) : fromDisplay(num(m[1]), "weight", s)) : null;
      if (kg === null) put("?");
      else if (isWeight || (lastWeight ? Math.abs(kg - lastWeight) <= lastWeight * 0.25 : /[.,]/.test(m[1]) && kg >= 30 && kg <= 250)) put(number(def, num(m[1]), unit, when));
      else put("?");
    } else {
      let feel = t.replace(/^(?:i have |i've got |i’ve got |got |have )?(?:an? )?/, "");
      let sev: number | null = null;
      feel = feel
        .replace(/\s*(10|[1-9])\s*(?:\/|out of)\s*10$/, (_x, n) => ((sev = Number(n)), ""))
        .replace(/^(?:bad|severe|strong|awful|terrible)\s+|\s+(?:bad|severe|a lot|very bad)$/, () => ((sev ??= 8), ""))
        .replace(/^(?:mild|slight|little|small|light)\s+|\s+(?:mild|slight|a little|a bit)$/, () => ((sev ??= 3), ""))
        .replace(/\s+quite a bit$/, () => ((sev ??= 5), ""))
        .trim();
      const name = said.get(feel);
      if (name) put({ symptom: { name, severity: sev, at: when }, said: sev === null ? name : `${name}, ${howBad(sev)}` });
      else out.rest.push(raw.trim());
    }
  }
  return out;
}
