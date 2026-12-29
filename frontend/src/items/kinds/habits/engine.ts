/*
 * Habit maths — a mirror of backend/app/items/kinds/habits/engine.py (keep
 * them in step). Days are handled as integer day numbers (days since
 * 1970-01-01, UTC) so loops over years are fast and DST-proof.
 *
 * Day-based schedules (daily, weekdays, every N days): each due day is done,
 * missed, skipped (neutral) or — today — pending until it's settled.
 * Period schedules (X per week / month): weeks or months are the unit; skips
 * shrink the requirement to ceil(times × available / days).
 * Avoid habits: a day counts once it's ticked, and its slips stay within
 * the limit. ``hits`` is the number the app shows; runs and scores stay on
 * the server, for the assistant.
 * Eras: a schedule / type / goal change keeps the old rules in ``history``
 * so every past day is judged by the rules it had. every-N-days counts
 * from ``anchor_date`` (a backfill never shifts it).
 *
 * Parity: backend/tests/habits_engine_fixtures.json holds inputs + the
 * Python engine's outputs; ``checkFixtures`` below recomputes them here.
 */
import { itemTimeZone } from "@/items/ui/format";

import type { Habit, HabitLog } from "./types";

export type Status = "done" | "missed" | "skipped" | "pending" | "off" | "neutral";

const DAY_MS = 86_400_000;
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

// ------------------------------------------------------------------ days

export function dn(day: string): number {
  const [y, m, d] = day.slice(0, 10).split("-").map(Number);
  return Math.round(Date.UTC(y, (m || 1) - 1, d || 1) / DAY_MS);
}

export function ds(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = Monday … 6 = Sunday. */
export function wd(n: number): number {
  return (((n + 3) % 7) + 7) % 7;
}

/** Today as the person counts it — before ``dayEndsAt`` o'clock it's still yesterday. */
export function logicalToday(dayEndsAt: number, now: Date = new Date()): string {
  const d = new Date(now.getTime() - (dayEndsAt || 0) * 3_600_000);
  // en-CA writes YYYY-MM-DD; the zone is the person's own, wherever the phone is.
  return new Intl.DateTimeFormat("en-CA", { timeZone: itemTimeZone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function weekStartOf(n: number, weekStart: number): number {
  return n - ((wd(n) - weekStart + 7) % 7);
}

export function periodOf(n: number, kind: string, weekStart: number): [number, number] {
  if (kind === "per_month") {
    const d = new Date(n * DAY_MS);
    const first = Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / DAY_MS);
    const next = Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / DAY_MS);
    return [first, next - 1];
  }
  const a = weekStartOf(n, weekStart);
  return [a, a + 6];
}

// ---------------------------------------------------------------- habits

export const isFlexible = (h: Pick<Habit, "schedule">) => h.schedule.kind === "per_week" || h.schedule.kind === "per_month";

export function startOf(h: Habit): number | null {
  if (h.start_date) return dn(h.start_date);
  const c: number[] = [];
  if (h.created_at) c.push(dn(h.created_at));
  if (h.logs.length) c.push(dn(h.logs[0].day));
  return c.length ? Math.min(...c) : null;
}

export const endOf = (h: Habit): number | null => (h.end_date ? dn(h.end_date) : null);

/** Where an every-N-days cadence counts from: ``anchor_date``, else the start. */
export const anchorOf = (h: Habit, start: number | null): number | null => (h.anchor_date ? dn(h.anchor_date) : start);

/** The fields that decide what a day needs; kept per era in ``history``. */
export const CONFIG_KEYS = ["type", "target", "limit", "schedule", "anchor_date", "day_targets"] as const;

export interface EraSpan {
  view: Habit;
  /** null = from the start */
  lo: number | null;
  /** null = still running */
  hi: number | null;
}

/** The habit's life in stretches with one set of rules each, oldest first. */
export function eras(h: Habit): EraSpan[] {
  const end = endOf(h);
  const hist = [...(h.history ?? [])].sort((a, b) => (a.until < b.until ? -1 : a.until > b.until ? 1 : 0));
  const out: EraSpan[] = [];
  let lo: number | null = null;
  for (const e of hist) {
    const until = dn(e.until);
    let hi = until - 1;
    if (end !== null && hi > end) hi = end;
    const view: Habit = {
      ...h,
      type: e.type ?? h.type,
      target: e.target ?? h.target,
      limit: e.limit ?? h.limit,
      schedule: e.schedule ?? h.schedule,
      anchor_date: e.anchor_date === undefined ? h.anchor_date : e.anchor_date,
      day_targets: e.day_targets ?? h.day_targets,
      history: [],
    };
    if (lo === null || hi >= lo) out.push({ view, lo, hi });
    lo = lo === null ? until : Math.max(lo, until);
  }
  if (end === null || lo === null || lo <= end) out.push({ view: h.history?.length ? { ...h, history: [] } : h, lo, hi: end });
  return out;
}

export const lastDay = (h: Habit, today: number) => {
  const e = endOf(h);
  return e === null ? today : Math.min(today, e);
};

/** Every day from the start to today (or the end) with the rules it had. */
export function dayViews(h: Habit, today: number): { n: number; v: Habit }[] {
  const start = startOf(h);
  if (start === null) return [];
  const last = lastDay(h, today);
  const es = eras(h);
  if (start > last || !es.length) return [];
  const out: { n: number; v: Habit }[] = [];
  let i = 0;
  for (let n = start; n <= last; n++) {
    while (i < es.length - 1 && es[i].hi !== null && n > (es[i].hi as number)) i++;
    out.push({ n, v: es[i].view });
  }
  return out;
}

/** The habit as it was set up on day ``n``. */
export function configOn(h: Habit, n: number): Habit {
  for (const e of eras(h)) if ((e.lo === null || n >= e.lo) && (e.hi === null || n <= e.hi)) return e.view;
  return h;
}

export type LogMap = Map<number, HabitLog>;

export function logMap(h: Habit): LogMap {
  const m: LogMap = new Map();
  for (const l of h.logs) m.set(dn(l.day), l);
  return m;
}

export function isDue(h: Habit, n: number, start: number | null): boolean {
  if (start === null || n < start) return false;
  const s = h.schedule;
  if (s.kind === "weekdays") return s.days.includes(wd(n));
  if (s.kind === "every_n_days") {
    const k = Math.max(2, s.every || 2);
    const a = anchorOf(h, start) ?? start;
    return (((n - a) % k) + k) % k === 0;
  }
  return true;
}

/** The day's goal: some weekdays may have a smaller one of their own. */
export const targetOn = (h: Habit, n: number): number => h.day_targets?.[String(wd(n))] || h.target || 1;

export const isSkipped = (l: HabitLog | undefined) => !!l?.skipped;

export function isMet(h: Habit, l: HabitLog | undefined, n: number): boolean {
  if (l?.skipped) return false;
  if (h.type === "avoid") return !!l && l.value <= (h.limit || 0);
  if (!l) return false;
  if (h.type === "yes_no") return l.value > 0;
  return l.value >= targetOn(h, n) - 1e-9;
}

/** An avoid habit whose slips already went past the limit — lost for the day. */
export function isFailed(h: Habit, l: HabitLog | undefined): boolean {
  return h.type === "avoid" && !!l && !l.skipped && l.value > (h.limit || 0);
}

export function isFinal(h: Habit, l: HabitLog | undefined, n: number, today: number): boolean {
  return n < today || isMet(h, l, n) || isFailed(h, l);
}

export function fraction(h: Habit, l: HabitLog | undefined, n: number): number {
  if (h.type === "avoid") return isMet(h, l, n) ? 1 : 0;
  if (!l || l.skipped) return 0;
  if (h.type === "yes_no") return l.value > 0 ? 1 : 0;
  return Math.max(0, Math.min(1, l.value / targetOn(h, n)));
}

// --------------------------------------------------------- day-based units

function dayStatusOf(v: Habit, n: number, start: number | null, today: number, logs: LogMap): Status {
  if (!isDue(v, n, start)) return "off";
  const l = logs.get(n);
  if (isSkipped(l)) return "skipped";
  if (isMet(v, l, n)) return "done";
  if (n === today && !isFailed(v, l)) return "pending";
  return "missed";
}

function flexDayStatus(v: Habit, n: number, logs: LogMap): Status {
  const l = logs.get(n);
  if (isSkipped(l)) return "skipped";
  return l && isMet(v, l, n) ? "done" : "off";
}

/** (day, status) from the start to today, each day under the rules it had. */
export function dayStatuses(h: Habit, today: number, logs: LogMap = logMap(h)): { n: number; s: Status }[] {
  const start = startOf(h);
  return dayViews(h, today).map(({ n, v }) => ({ n, s: isFlexible(v) ? flexDayStatus(v, n, logs) : dayStatusOf(v, n, start, today, logs) }));
}

// ------------------------------------------------------ period-based units

export interface Period {
  start: number;
  end: number;
  required: number;
  done: number;
  left: number;
  status: Status;
}

function eraPeriods(v: Habit, first: number, cap: number | null, today: number, weekStart: number, logs: LogMap): Period[] {
  const kind = v.schedule.kind;
  const times = v.schedule.times || 1;
  const out: Period[] = [];
  const last = cap === null ? today : Math.min(today, cap);
  let [a, b] = periodOf(first, kind, weekStart);
  while (a <= last) {
    const length = b - a + 1;
    let available = 0;
    let done = 0;
    let left = 0;
    for (let n = a; n <= b; n++) {
      if (n < first || (cap !== null && n > cap)) continue;
      const l = logs.get(n);
      if (isSkipped(l)) continue;
      available++;
      if (n <= today && isMet(v, l, n)) done++;
      else if (n > today || (n === today && !isFailed(v, l))) left++;
    }
    const required = Math.min(times, available, Math.ceil((times * available) / length - 1e-9));
    const current = a <= today && today <= b && (cap === null || cap >= today);
    let status: Status;
    if (required <= 0) status = "neutral";
    else if (done >= required) status = "done";
    else if (current && done + left >= required) status = "pending";
    else status = "missed";
    out.push({ start: a, end: b, required, done, left: current ? left : 0, status });
    a = b + 1;
    b = periodOf(a, kind, weekStart)[1];
  }
  return out;
}

/** Eras overlapping the habit's life up to today: (view, first day, cap). */
function eraSpans(h: Habit, today: number): { v: Habit; first: number; cap: number | null }[] {
  const start = startOf(h);
  if (start === null) return [];
  const last = lastDay(h, today);
  const out: { v: Habit; first: number; cap: number | null }[] = [];
  for (const e of eras(h)) {
    const first = e.lo === null ? start : Math.max(start, e.lo);
    if (first > last || (e.hi !== null && e.hi < first)) continue;
    out.push({ v: e.view, first, cap: e.hi });
  }
  return out;
}

export function periods(h: Habit, today: number, weekStart: number, logs: LogMap = logMap(h)): Period[] {
  const out: Period[] = [];
  for (const { v, first, cap } of eraSpans(h, today)) if (isFlexible(v)) out.push(...eraPeriods(v, first, cap, today, weekStart, logs));
  return out;
}

// ------------------------------------------------------------- the number

/** Everything it was asked for, in order: periods for X-per-period eras, days otherwise. */
export function unitStatuses(h: Habit, today: number, weekStart: number, logs: LogMap = logMap(h)): Status[] {
  const start = startOf(h);
  const out: Status[] = [];
  for (const { v, first, cap } of eraSpans(h, today)) {
    if (isFlexible(v)) for (const p of eraPeriods(v, first, cap, today, weekStart, logs)) out.push(p.status);
    else {
      const last = cap === null ? today : Math.min(today, cap);
      for (let n = first; n <= last; n++) out.push(dayStatusOf(v, n, start, today, logs));
    }
  }
  return out;
}

export const HITS_DAYS = 30;

/** The number the app shows: ``done`` of the ``of`` days it was on, over the
 *  last 30 (``of`` is null for "3 times a week": only the times count there).
 *  Today joins in once it's settled, so no morning starts with a day lost. */
export function hits(h: Habit, today: number, logs: LogMap = logMap(h)): { done: number; of: number | null } {
  const all = dayStatuses(h, today, logs);
  let end = lastDay(h, today);
  const last = all[all.length - 1]?.s;
  if (end === today && last !== "done" && last !== "missed") end--;
  let done = 0;
  let of = 0;
  for (const { n, s } of all) {
    if (n <= end - HITS_DAYS || n > end) continue;
    if (s === "done") done++;
    if (s === "done" || s === "missed") of++;
  }
  return { done, of: isFlexible(h) ? null : of };
}

/** "26 of the last 30 days", "20 of 22 days", "9 times in 30 days", "new". */
export function sayHits(h: Habit, today: number, logs: LogMap = logMap(h)): string {
  const { done, of } = hits(h, today, logs);
  if (of === null) return `${done} time${done === 1 ? "" : "s"} in 30 days`;
  if (of === 0) return "new";
  if (of === HITS_DAYS) return `${done} of the last 30 days`;
  return `${done} of ${of} day${of === 1 ? "" : "s"}`;
}

/** One bead of the last five weeks. */
export type Bead = "done" | "part" | "rest" | "missed" | "off";

export function beads(h: Habit, today: number, days: number, logs: LogMap = logMap(h)): Bead[] {
  const st = new Map(dayStatuses(h, today, logs).map((x) => [x.n, x.s]));
  const out: Bead[] = [];
  for (let n = today - days + 1; n <= today; n++) {
    const s = st.get(n);
    if (s === "done") out.push("done");
    else if (s === "skipped") out.push("rest");
    else if (fraction(configOn(h, n), logs.get(n), n) > 0) out.push(s !== "missed" && isMet(configOn(h, n), logs.get(n), n) ? "done" : "part"); // done on a day off is still done
    else if (s === "missed") out.push("missed");
    else out.push("off");
  }
  return out;
}

// ----------------------------------------------------------------- today

export interface DayState {
  /** Expected on this day (day-based due, or a period still open). */
  due: boolean;
  done: boolean;
  skipped: boolean;
  failed: boolean;
  value: number;
  log: HabitLog | undefined;
  period?: Period;
}

export function dayState(h: Habit, n: number, today: number, weekStart: number, logs: LogMap = logMap(h)): DayState {
  const start = startOf(h);
  const l = logs.get(n);
  const out: DayState = {
    due: false,
    done: isMet(h, l, n),
    skipped: isSkipped(l),
    failed: isFailed(h, l),
    value: l && !l.skipped ? l.value : 0,
    log: l,
  };
  const end = endOf(h);
  if (start === null || start > n || (end !== null && n > end)) return out;
  if (isFlexible(h)) {
    const ps = periods(h, Math.max(n, today), weekStart, logs);
    const [a] = periodOf(n, h.schedule.kind, weekStart);
    const p = ps.find((x) => x.start === a);
    if (p) {
      out.period = p;
      out.due = (p.status === "pending" || out.done) && !out.skipped;
    }
  } else {
    out.due = isDue(h, n, start) && !out.skipped;
  }
  return out;
}

// ----------------------------------------------------------- descriptions

const OFTEN = ["", "Once", "Twice", "Three times", "Four times", "Five times", "Six times", "Seven times"];
export const howOften = (n: number): string => OFTEN[n] ?? `${n} times`;

export function describeSchedule(h: Habit): string {
  const s = h.schedule;
  if (s.kind === "weekdays") {
    const d = s.days;
    if (d.join() === "0,1,2,3,4") return "Monday to Friday";
    if (d.join() === "5,6") return "At weekends";
    if (d.length === 1) return `On ${WEEKDAY_NAMES[d[0]]}s`;
    return `${d.slice(0, -1).map((x) => WEEKDAYS[x]).join(", ")} and ${WEEKDAYS[d[d.length - 1]]}`;
  }
  if (s.kind === "per_week") return `${howOften(s.times)} a week`;
  if (s.kind === "per_month") return `${howOften(s.times)} a month`;
  if (s.kind === "every_n_days") return s.every === 2 ? "Every other day" : `Every ${s.every} days`;
  return "Every day";
}

export function fmtN(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export function describeGoal(h: Habit): string {
  if (h.type === "avoid") return h.limit ? `at most ${h.limit} ${h.unit || "times"}` : "giving it up";
  if (h.type === "yes_no") return "";
  let out = `${fmtN(h.target)} ${h.type === "duration" ? "minutes" : h.unit || "times"}`;
  const same = new Map<number, number[]>();
  for (const [d, v] of Object.entries(h.day_targets ?? {})) same.set(v, [...(same.get(v) ?? []), Number(d)]);
  for (const [v, d] of same) out += `, ${fmtN(v)} ${d.join() === "5,6" ? "at weekends" : `on ${d.map((x) => WEEKDAY_NAMES[x]).join(" and ")}`}`;
  return out;
}

// ------------------------------------------------------------- parity

export interface FixtureCase {
  name: string;
  habit: Habit;
  today: string;
  week_start: number;
  expected: Record<string, unknown>;
}

/** What this side works out too (the Python test has more in its fixtures). */
export function fixtureOutputs(h: Habit, todayDay: string, weekStart: number): Record<string, unknown> {
  const t = dn(todayDay);
  return {
    units: unitStatuses(h, t, weekStart).join(","),
    days: dayStatuses(h, t).map((x) => x.s[0]).join(""),
    hits: sayHits(h, t),
  };
}

/** Recompute every fixture; returns the mismatches (empty = in step with Python). */
export function checkFixtures(cases: FixtureCase[]): string[] {
  const bad: string[] = [];
  for (const c of cases) {
    const got = fixtureOutputs(c.habit, c.today, c.week_start);
    for (const [k, g] of Object.entries(got)) {
      const want = c.expected[k];
      if (g !== want) bad.push(`${c.name}.${k}: python ${JSON.stringify(want)} vs ts ${JSON.stringify(g)}`);
    }
  }
  return bad;
}
