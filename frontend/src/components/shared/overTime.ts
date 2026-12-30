import { fmt, timeLabel, uses12h } from "@/calendar/dates";

/**
 * What a graph over time is worked out from: where its line goes, which times
 * stand under it, what it says at a moment. Plain functions; ``TimeChart``
 * draws them. Times are in seconds.
 */

/** A moment and its value; or a stretch of time with its average, lowest and highest. ``null``: nothing is known there. */
export type Point = [t: number, v: number | null, lo?: number | null, hi?: number | null];

export interface TimeData {
  kind: "line" | "bars" | "steps";
  start: number;
  end: number;
  /** How long one point stands for; 0 is the moment itself. */
  step: number;
  points: Point[];
  low?: [number, number] | null;
  high?: [number, number] | null;
}

const DAY = 86_400;
const midnight = (t: number) => {
  const d = new Date(t * 1000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
};

/** The parts of a line, from one gap to the next. */
export function runs(points: Point[]): Point[][] {
  const out: Point[][] = [[]];
  for (const p of points) {
    if (p[1] === null) out.push([]);
    else out[out.length - 1].push(p);
  }
  return out.filter((r) => r.length > 0);
}

/** A smooth line through these that never goes above or below them (Fritsch and Carlson). */
export function curve(p: [number, number][]): string {
  const f = (n: number) => n.toFixed(1);
  if (p.length === 0) return "";
  if (p.length === 1) return `M${f(p[0][0])} ${f(p[0][1])}`;
  const n = p.length;
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) slope.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0] || 1e-6));
  const at = p.map((_, i) => (i === 0 ? slope[0] : i === n - 1 ? slope[n - 2] : slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2));
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      at[i] = at[i + 1] = 0;
      continue;
    }
    const [a, b] = [at[i] / slope[i], at[i + 1] / slope[i]];
    const far = a * a + b * b;
    if (far > 9) {
      const by = 3 / Math.sqrt(far);
      at[i] = by * a * slope[i];
      at[i + 1] = by * b * slope[i];
    }
  }
  let d = `M${f(p[0][0])} ${f(p[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const third = (p[i + 1][0] - p[i][0]) / 3;
    d += `C${f(p[i][0] + third)} ${f(p[i][1] + at[i] * third)} ${f(p[i + 1][0] - third)} ${f(p[i + 1][1] - at[i + 1] * third)} ${f(p[i + 1][0])} ${f(p[i + 1][1])}`;
  }
  return d;
}

/** From the lowest to the highest that is drawn, never so close that a tenth of a degree looks like a mountain. */
export function reach(data: TimeData, least: number): [number, number] {
  let [lo, hi] = [Infinity, -Infinity];
  for (const [, v, a, b] of data.points) {
    if (v === null) continue;
    lo = Math.min(lo, v, a ?? v);
    hi = Math.max(hi, v, b ?? v);
  }
  if (lo > hi) return [0, 1];
  if (data.kind === "bars") return [Math.min(0, lo), hi > 0 ? hi : 1];
  const more = Math.max(0, least - (hi - lo)) / 2;
  return [lo - more, hi + more];
}

/** Round numbers to draw a line at: three or four of them. */
export function marks(lo: number, hi: number, most = 4): number[] {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const rough = span / most;
  const ten = 10 ** Math.floor(Math.log10(rough));
  const by = [1, 2, 5, 10].map((m) => m * ten).find((s) => span / s <= most) ?? 10 * ten;
  const out: number[] = [];
  for (let i = Math.ceil(lo / by - 1e-9); i * by <= hi + 1e-9; i++) out.push(Number((i * by).toPrecision(12)));
  return out;
}

const hourWords = (d: Date) => (uses12h() ? fmt(d, { hour: "numeric" }) : timeLabel(d));

/** The times that stand under it: hours for a day, days for a week, dates for longer. */
export function times(start: number, end: number, width: number): { t: number; says: string }[] {
  const out: { t: number; says: string }[] = [];
  const span = end - start;
  if (span <= 2 * DAY) {
    const every = width < 250 ? 12 : 6;
    for (let d = midnight(start); d.getTime() / 1000 < end; d = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + every)) {
      const t = d.getTime() / 1000;
      if (t > start) out.push({ t, says: hourWords(d) });
    }
    return out;
  }
  const days = Math.round(span / DAY);
  const every = days <= 8 ? (width < 300 ? 2 : 1) : width < 420 ? 10 : 5;
  const last = midnight(end - 1);
  for (let i = 0; ; i += every) {
    const d = new Date(last.getFullYear(), last.getMonth(), last.getDate() - i);
    const t = d.getTime() / 1000;
    if (t < start) break;
    out.unshift({ t, says: fmt(d, days <= 8 ? { weekday: "short" } : { day: "numeric", month: "short" }) });
  }
  return out;
}

/** "3:20 pm", "Tuesday, 3 pm", "12 March": a moment, or what one point stands for. */
export function momentWords(t: number, step: number, now = Date.now() / 1000): string {
  const d = new Date(t * 1000);
  if (step >= DAY) return fmt(d, { weekday: "short", day: "numeric", month: "short" });
  const today = midnight(now).getTime() / 1000;
  const time = step ? hourWords(d) : timeLabel(d);
  if (t >= today) return time;
  if (now - t < DAY * 1.5 && t >= today - DAY) return `Yesterday, ${time}`;
  return `${fmt(d, { weekday: "long" })}, ${time}`;
}

/** "2 h 10 min", "45 min", "under a minute". */
export function spanWords(seconds: number): string {
  const mins = Math.round(seconds / 60);
  if (mins < 1) return "under a minute";
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  if (h >= 48) return `${Math.floor(h / 24)} days`;
  return mins % 60 ? `${h} h ${mins % 60} min` : `${h} h`;
}

export interface Stretch {
  from: number;
  to: number;
  on: boolean | null;
}
/** On, off, on: from one change to the next, within the time that is shown. */
export function stretches(data: Pick<TimeData, "points" | "start" | "end">): Stretch[] {
  const out: Stretch[] = [];
  data.points.forEach(([t, v], i) => {
    const from = Math.max(data.start, t);
    const to = Math.min(data.end, data.points[i + 1]?.[0] ?? data.end);
    const on = v === null ? null : v > 0;
    if (to <= from) return;
    const last = out[out.length - 1];
    if (last && last.on === on && last.to === from) last.to = to;
    else out.push({ from, to, on });
  });
  return out;
}

/** The days this covers, each from midnight to midnight, as far as it is shown. */
export function daysOf(start: number, end: number): { from: number; to: number; says: string }[] {
  const out: { from: number; to: number; says: string }[] = [];
  for (let d = midnight(start); d.getTime() / 1000 < end; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() / 1000;
    out.push({ from: d.getTime() / 1000, to: next, says: fmt(d, { weekday: "short" }) });
  }
  return out;
}

/** The point nearest to this moment. */
export function nearest(points: Point[], t: number, step = 0): number {
  let best = -1;
  let far = Infinity;
  points.forEach((p, i) => {
    if (p[1] === null) return;
    const by = Math.abs(p[0] + step / 2 - t);
    if (by < far) [best, far] = [i, by];
  });
  return best;
}
