import { addDays, fmtNum, parseDay, uid } from "@/items/ui";

import { DAY_ENDS_AT, nowHM, today as todayNow } from "./clock";
import { ensureDay, guessSlot, meals, scaleTotals, total } from "./lib";
import type { Entry, MealsData, Nutrients, Portion, SavedMeal, Settings } from "./types";

/*
 * A day as its lines. A named meal is one line however many foods are in it;
 * so is what was logged in one go, and foods of the same meal added one after
 * the other. Nothing here is stored but ``group`` and the meal's name.
 */

export interface Row {
  /** Stays the same while the line is changed. */
  key: string;
  entries: Entry[];
  ids: string[];
  name: string;
  detail: string;
  n: Nutrients;
  time: string | null;
  slot: string;
  guess: boolean;
  mealId: string | null;
  scale: number;
}

/** Added so soon after each other that it was one meal. */
const TOGETHER = 10;
const USUALLY: Record<string, number> = { breakfast: 480, lunch: 750, snacks: 930, dinner: 1110 };

/** Minutes into the diary's day: one in the morning comes after eleven at night. */
export function minutes(hm: string | null | undefined): number | null {
  if (!hm || hm.length < 5) return null;
  const m = Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
  return m < DAY_ENDS_AT * 60 ? m + 1440 : m;
}

export function slotName(s: Settings, id: string): string {
  return s.meal_slots.find((x) => x.id === id)?.name ?? "Other";
}

const SIZE = /^(extra large|large|medium|small|whole|regular|average|jumbo|piece|serving|portion|item|fruit|egg|nut|berry|berrie|unit)s?$/i;
const many = (w: string) => (/s$|^(g|ml|oz|l|tbsp|tsp|cl|dl)$/i.test(w) ? w : /(ch|sh|x)$/i.test(w) ? `${w}es` : `${w}s`);
const quarter: Record<string, string> = { "0.25": "¼", "0.5": "½", "0.75": "¾", "1.25": "1¼", "1.5": "1½", "1.75": "1¾", "2.5": "2½" };
export const num = (n: number): string => quarter[String(Math.round(n * 100) / 100)] ?? fmtNum(n, n < 10 ? 2 : 0);

const COOKED = /^(hard-boiled|soft-boiled|boiled|scrambled|fried|poached|baked|roasted|roast|steamed|grilled|mashed|smoked|dried|frozen|canned|tinned)\b/i;

/** The built-in list says "Milk, whole (3.25%)"; a person says "milk". */
export function shortName(p: Pick<Portion, "name"> & Partial<Pick<Portion, "food_ref" | "serving_label">>): string {
  if (!p.food_ref?.startsWith("b:")) return p.name;
  const [first, second = ""] = p.name.replace(/\s*\(.*?\)/g, "").split(/,\s*/);
  const kinds = first.split(" / ");
  const name = kinds.find((k) => k.toLowerCase() === p.serving_label?.toLowerCase()) ?? kinds[0];
  const how = COOKED.exec(second)?.[0];
  const said = how ? `${how} ${name.toLowerCase()}` : name;
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** "Sourdough toast" in the middle of a sentence; a brand keeps its capital. */
const lower = (p: Portion) => {
  const name = shortName(p);
  return p.brand || /^\S*[A-Z]\S*[A-Z]/.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1);
};

/** How much of it, alone: "2 slices", "150 g". "" for simply one. */
export function amountWords(p: Portion): string {
  if (p.unit === "serving") {
    const label = p.serving_label.replace(/\s*\(.*?\)/g, "").trim();
    const m = /^(\d+(?:\.\d+)?)\s+(.+)$/.exec(label);
    if (!label || label === "quick add" || label === "1 portion") return p.amount === 1 ? "" : `${num(p.amount)} times`;
    if (!m) return p.amount === 1 ? label : `${num(p.amount)} × ${label}`;
    const n = p.amount * Number(m[1]);
    const word = m[2].split(",")[0].trim();
    if (/^(g|ml|oz)\b/i.test(word)) return `${num(n)} ${word}`;
    if (SIZE.test(word)) return `${num(n)} ${/^(piece|serving|portion|item|unit)$/i.test(word) && n !== 1 ? many(word) : word}`;
    return `${num(n)} ${n > 1 && !/\s/.test(word) ? many(word) : word}`;
  }
  if (p.unit === "kcal") return "";
  return `${num(p.amount)} ${{ g: "g", ml: "ml", oz: "oz", cup: p.amount > 1 ? "cups" : "cup", tbsp: "tbsp", tsp: "tsp", floz: "fl oz" }[p.unit]}`;
}

/** "2 eggs", "2 slices sourdough toast", "150 g chicken breast". */
export function foodWords(p: Portion): string {
  const name = lower(p);
  const amount = amountWords(p);
  if (!amount || amount.toLowerCase() === name.toLowerCase()) return name;
  if (p.unit === "serving") {
    const [n, ...rest] = amount.split(" ");
    const word = rest.join(" ");
    if (SIZE.test(word) || word === "times") {
      if (n === "1") return name;
      // "2 eggs": only a name that's one plain word can be counted.
      return /^[a-z -]+$/.test(name) && !/(s|sushi|rice|bread|toast|fruit|salad|soup|pasta|fish|chicken|beef)$/.test(name) && Number(n) >= 2 ? `${n} ${many(name)}` : `${n} ${name}`;
    }
    if (word.toLowerCase().includes(name.toLowerCase())) return amount;
  }
  return `${amount} ${name}`;
}

const list = (items: Portion[]): string => items.map(foodWords).join(", ");
export const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
/** "2 eggs, 2 slices sourdough bread, coffee", on a line of its own. */
export const listWords = (items: Portion[]): string => cap(list(items));

const sizeWords: Record<string, string> = { "0.5": "half", "1.5": "one and a half", "2": "double", "0.25": "a quarter" };
export const scaleWords = (x: number): string => (Math.abs(x - 1) < 0.005 ? "" : sizeWords[String(Math.round(x * 100) / 100)] ?? `${num(x)} times`);

function rowOf(key: string, es: Entry[], s: Settings): Row {
  const first = es[0];
  const scale = first.meal_scale ?? 1;
  const guess = es.some((e) => e.estimate);
  const alone = es.length === 1 && !first.meal_name;
  const why = alone && guess ? (first.why ? `A guess: ${first.why}` : "A guess") : "";
  const detail = alone ? [amountWords(first), why].filter(Boolean).join(". ") : [scaleWords(first.meal_name ? scale : 1), list(es)].filter(Boolean).join(": ");
  return {
    key,
    entries: es,
    ids: es.map((e) => e.id),
    name: first.meal_name || (alone ? shortName(first) : slotName(s, first.slot)),
    detail: cap(detail),
    n: total(es),
    time: es.find((e) => e.time)?.time ?? null,
    slot: first.slot,
    guess,
    mealId: first.meal_id ?? null,
    scale,
  };
}

/** Where a line lies in the day. Without a time: when that meal usually is. */
export function placeOf(r: { time: string | null; slot: string }, s: Settings): number {
  const at = minutes(r.time);
  if (at !== null) return at;
  const i = s.meal_slots.findIndex((x) => x.id === r.slot);
  return USUALLY[r.slot] ?? 600 + Math.max(0, i) * 60;
}

export function rowsOf(entries: Entry[], s: Settings): Row[] {
  const lines: { key: string; es: Entry[] }[] = [];
  const by = new Map<string, { key: string; es: Entry[] }>();
  const loose = new Map<string, { key: string; es: Entry[] }>();
  for (const e of entries) {
    if (e.group) {
      const has = by.get(e.group);
      if (has) has.es.push(e);
      else {
        const line = { key: e.group, es: [e] };
        by.set(e.group, line);
        lines.push(line);
      }
      continue;
    }
    const near = loose.get(e.slot);
    const last = near && minutes(near.es[near.es.length - 1].time);
    const at = minutes(e.time);
    if (near && (last === at || (last !== null && last !== undefined && at !== null && Math.abs(at - last) <= TOGETHER))) near.es.push(e);
    else {
      const line = { key: e.id, es: [e] };
      loose.set(e.slot, line);
      lines.push(line);
    }
  }
  return lines
    .map((l) => rowOf(l.key, l.es, s))
    .map((r, i) => ({ r, i, at: placeOf(r, s) }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map((x) => x.r);
}

// ------------------------------------------------------------ amounts

const r1 = (n: number) => Math.round(n * 10) / 10;
const neat = (n: number) => Math.round(n * 100) / 100;

/** So many times as much of it. */
export function times<T extends Portion>(p: T, f: number): T {
  return f === 1 ? p : { ...p, amount: neat(p.amount * f), grams: p.grams ? r1(p.grams * f) : p.grams, n: scaleTotals(p.n, f) };
}

/** What a plus or minus adds to this amount: a slice, half a cup, 25 grams. */
export function stepOf(p: Portion): number {
  if (p.unit === "g" || p.unit === "ml") return p.amount > 250 ? 50 : p.amount > 60 ? 25 : p.amount > 15 ? 10 : 5;
  if (p.unit === "serving") {
    const lead = Number(/^(\d+(?:\.\d+)?)\s/.exec(p.serving_label)?.[1] ?? 1);
    if (/^\d+(\.\d+)?\s+(g|ml)\b/i.test(p.serving_label)) return 0.5;
    return lead > 1 ? 1 / lead : /cup|bowl|plate|glass/i.test(p.serving_label) || p.amount % 1 ? 0.5 : 1;
  }
  return p.unit === "kcal" ? 1 : 0.5;
}

/** One step more or less; never less than half a step. */
export function stepped(p: Portion, by: 1 | -1): number {
  const step = stepOf(p);
  const next = neat(p.amount + by * step);
  return next > 0.001 ? next : p.amount > step / 2 + 0.001 ? neat(step / 2) : p.amount;
}

// ---------------------------------------------------------- saved meals

/** Only what a saved meal keeps of an entry. */
export function portionOfEntry(e: Portion): Portion {
  const { name, brand, food_ref, amount, unit, serving_id, serving_label, grams, n, estimate, why } = e;
  return { name, brand, food_ref, amount, unit, serving_id, serving_label, grams, n, estimate, ...(estimate && why ? { why } : {}) };
}

/** The foods of a line as for one of the meal. */
export const perServe = (r: Pick<Row, "entries" | "scale">): Portion[] => r.entries.map((e) => times(portionOfEntry(e), 1 / (r.scale || 1)));

/** Whether a line was changed since it was logged as this meal. */
export function differs(r: Pick<Row, "entries" | "scale">, m: SavedMeal): boolean {
  const have = perServe(r);
  return have.length !== m.items.length || have.some((p, i) => p.name !== m.items[i].name || Math.abs(p.n.kcal - m.items[i].n.kcal) > Math.max(6, m.items[i].n.kcal * 0.04));
}

/** The meal of the day it belongs to, else the one of this moment. */
export function slotOf(m: Pick<SavedMeal, "slot">, s: Settings): string {
  return m.slot && s.meal_slots.some((x) => x.id === m.slot && !x.hidden) ? m.slot : guessSlot(s.meal_slots);
}

/** Its entries for a day. Made once, outside ``item.update`` (the ids are random). */
export function mealEntries(m: SavedMeal, scale: number, slot: string, day: string): Entry[] {
  const group = uid("g");
  const time = day === todayNow() ? nowHM() : null;
  return m.items.map((p) => ({ ...times(p, scale), id: uid("e"), slot, source: "meal" as const, time, note: "", group, meal_id: m.id, meal_name: m.name, meal_scale: scale }));
}

export const MOST_A_DAY = 80;

export function addEntries(d: MealsData, day: string, es: Entry[]): void {
  const x = ensureDay(d, day);
  const have = new Set(x.entries.map((e) => e.id));
  for (const e of es) if (!have.has(e.id) && x.entries.length < MOST_A_DAY) x.entries.push(e);
}

export function dropEntries(d: MealsData, day: string, ids: string[]): void {
  const x = d.days[day];
  if (x) x.entries = (x.entries ?? []).filter((e) => !ids.includes(e.id));
}

/** The meals you make, the ones had most (and lately) first. */
export function mealsByUse(d: MealsData): SavedMeal[] {
  const from = addDays(todayNow(), -60);
  const used = new Map<string, number>();
  const seen = new Set<string>();
  for (const [day, x] of Object.entries(d.days)) {
    if (day < from) continue;
    for (const e of x.entries) {
      if (!e.meal_id || seen.has(`${day}${e.group}`)) continue;
      seen.add(`${day}${e.group}`);
      used.set(e.meal_id, (used.get(e.meal_id) ?? 0) + 1);
    }
  }
  return [...meals(d).meals].sort((a, b) => (used.get(b.id) ?? 0) - (used.get(a.id) ?? 0) || ((b.created ?? "") > (a.created ?? "") ? 1 : -1));
}

// ----------------------------------------------------------- what day it is

/** "today", "yesterday", "on Monday", "on 4 December": always said when something is logged. */
export function onDay(day: string, today = todayNow()): string {
  if (day === today) return "today";
  if (day === addDays(today, -1)) return "yesterday";
  if (day === addDays(today, 1)) return "tomorrow";
  const d = parseDay(day);
  if (day > addDays(today, -7) && day < today) return `on ${d.toLocaleDateString(undefined, { weekday: "long" })}`;
  return `on ${d.toLocaleDateString(undefined, { day: "numeric", month: "long", ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }) })}`;
}

/** The day's name above the list, with its date beside it. */
export function dayTitle(day: string, today = todayNow()): { name: string; date: string } {
  const d = parseDay(day);
  const near = day === today ? "Today" : day === addDays(today, -1) ? "Yesterday" : day === addDays(today, 1) ? "Tomorrow" : null;
  return {
    name: near ?? d.toLocaleDateString(undefined, { weekday: "long" }),
    date: d.toLocaleDateString(undefined, { ...(near ? { weekday: "short" as const } : {}), day: "numeric", month: near ? "short" : "long", ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" as const }) }),
  };
}

/** "7:50" as the person's own clock writes it. */
export function clockWords(hm: string): string {
  const [h, m] = hm.split(":").map(Number);
  return new Date(2020, 0, 1, h, m).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export const unitTotal = (items: Portion[]): number => items.reduce((t, i) => t + i.n.kcal, 0);
