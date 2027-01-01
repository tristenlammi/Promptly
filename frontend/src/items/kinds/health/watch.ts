import type { HealthData, Reading, SleepSpan } from "./types";

/*
 * What a watch or a phone measured, seen as readings: mirrors
 * backend/app/items/kinds/health/watch.py (``rows``, ``take_out``). The same
 * night, or the same day's steps, is never there twice: what the person typed
 * comes first.
 */

export const DAY_METRICS = ["steps", "resting_hr", "heart", "spo2", "hrv", "breathing", "skin"] as const;
type DayMetric = (typeof DAY_METRICS)[number];
const MAX_GONE = 5000;

const ms = (iso: string | null | undefined): number => (iso ? new Date(iso).getTime() : NaN);

function blank(id: string, metric: string, at: string, value: number, src: string): Reading {
  return { id, metric, at, value, sys: null, dia: null, pulse: null, arm: null, position: null, context: null, bed: null, quality: null, note: "", src };
}

/** Is what the person wrote about this same sleep? */
function overlaps(typed: Reading, span: SleepSpan): boolean {
  const end = ms(typed.at);
  const start = ms(typed.bed);
  if (Number.isNaN(start) || Number.isNaN(end)) return true; // "7 hours", without times: it's about the night
  return ms(span.start) < end && start < ms(span.end);
}

/** A phone and a watch that both saw it: the one that knows more about it. */
function apart<T extends { start: string }>(spans: T[], end: (s: T) => number, known: (s: T) => boolean, size: (s: T) => number): T[] {
  if (spans.length < 2) return spans;
  const out: { a: number; b: number; s: T }[] = [];
  for (const s of [...spans].sort((x, y) => Number(known(y)) - Number(known(x)) || size(y) - size(x))) {
    const a = ms(s.start);
    const b = end(s);
    if (!Number.isNaN(a) && !Number.isNaN(b) && !out.some((o) => a < o.b && o.a < b)) out.push({ a, b, s });
  }
  return out.map((o) => o.s);
}

const cache = new WeakMap<HealthData, Record<string, Reading[]>>();

/** Every reading by kind, typed and measured, oldest first, each once.
 *  Worked out once for a state of the file. */
export function allRows(data: HealthData): Record<string, Reading[]> {
  const had = cache.get(data);
  if (had) return had;
  const out: Record<string, Reading[]> = {};
  for (const r of data.readings) (out[r.metric] ??= []).push(r);
  const watch = data.watch;
  if (watch) {
    const have: Record<string, Set<string>> = {};
    const typed = new Map<string, Reading[]>();
    // A day the person has a number for already keeps it; of steps the higher counts.
    for (const m of ["resting_hr", "spo2"]) have[m] = new Set((out[m] ?? []).map((r) => r.at.slice(0, 10)));
    for (const r of out.sleep ?? []) if (r.value !== null) typed.set(r.at.slice(0, 10), [...(typed.get(r.at.slice(0, 10)) ?? []), r]);
    for (const [day, w] of Object.entries(watch)) {
      for (const m of DAY_METRICS) {
        const t = w[m];
        if (t && !have[m]?.has(day)) (out[m] ??= []).push({ ...blank(`${m}:${day}`, m, `${day}T23:59`, t.v, t.src), low: t.low, high: t.high });
      }
      for (const s of apart(w.sleep ?? [], (x) => ms(x.end), (x) => !!(x.deep || x.rem), (x) => x.h)) {
        if (typed.get(day)?.some((r) => overlaps(r, s))) continue;
        (out.sleep ??= []).push({ ...blank(s.id, "sleep", s.end, s.h, s.src), bed: s.start, deep: s.deep, rem: s.rem, light: s.light, awake: s.awake });
      }
      for (const m of apart(w.moves ?? [], (x) => ms(x.start) + x.min * 60_000, (x) => !!x.km, (x) => x.min)) (out.exercise ??= []).push({ ...blank(m.id, "exercise", m.start, m.min, m.src), what: m.what });
    }
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  cache.set(data, out);
  return out;
}

export function rowsOf(data: HealthData, metric: string): Reading[] {
  return allRows(data)[metric] ?? [];
}

/** Did a device measure it, and not the person write it down? */
export const measured = (r: Reading): boolean => !!r.src && r.src !== "journal";

/** Take one entry out (a mutator helper). Something a device sent is
 *  remembered, so it doesn't come back with the next sync. */
export function takeOut(d: HealthData, id: string): void {
  let from = d.readings.find((r) => r.id === id && measured(r)) !== undefined;
  d.readings = d.readings.filter((r) => r.id !== id);
  const colon = id.indexOf(":");
  const days = d.watch ?? {};
  if (colon > 0) {
    const metric = id.slice(0, colon) as DayMetric;
    const day = id.slice(colon + 1);
    if (days[day]?.[metric]) {
      delete days[day][metric];
      from = true;
      if (!Object.keys(days[day]).length) delete days[day];
    }
  } else
    for (const [day, w] of Object.entries(days)) {
      for (const k of ["sleep", "moves"] as const) {
        const list = w[k] as { id: string }[] | undefined;
        if (!list?.some((x) => x.id === id)) continue;
        const kept = list.filter((x) => x.id !== id);
        if (kept.length) (w as Record<string, unknown>)[k] = kept;
        else delete w[k];
        from = true;
      }
      if (!Object.keys(w).length) delete days[day];
    }
  if (from && !(d.gone ?? []).includes(id)) d.gone = [...(d.gone ?? []), id].slice(-MAX_GONE);
}

/** Google calls its app just "Health" on the phone, as this one is called here. */
export const sourceName = (name: string | undefined): string => (name === "Health" ? "Google Health" : (name ?? ""));

/** "From your watch", or "" for what the person wrote. */
export function fromWhere(data: HealthData, r: Reading): string {
  if (!r.src) return "";
  if (r.src === "journal") return "From your Journal";
  const s = data.sources?.find((x) => x.id === r.src);
  return s?.kind === "watch" ? "From your watch" : s?.kind === "scale" ? "From your scale" : s?.kind === "phone" ? "From your phone" : `From ${sourceName(s?.name) || "another device"}`;
}
