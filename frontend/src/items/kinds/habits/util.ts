import { timeLabel } from "@/calendar/dates";
import { nowISO, uid } from "@/items/ui/format";

import { configOn, describeGoal, describeSchedule, dn, ds, isMet, logicalToday, startOf, targetOn } from "./engine";
import type { Habit, HabitLog, HabitsData, TimeOfDay } from "./types";

/** The colours a new habit takes turns with (the server has the same ones). */
export const COLOURS = ["#5A9E57", "#4B8FC4", "#C08A35", "#C9694F", "#9A74C4", "#3D9A86", "#CC6688", "#5B79CC"];

export const TIMES: { id: TimeOfDay; label: string }[] = [
  { id: "morning", label: "Morning" },
  { id: "afternoon", label: "Afternoon" },
  { id: "evening", label: "Evening" },
  { id: "anytime", label: "Any time" },
];

export function slugId(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30) || "habit";
  if (!taken.has(base)) return base;
  return `${base}-${uid().slice(0, 4)}`;
}

export function blankHabit(data: HabitsData, partial: Partial<Habit> = {}, createdAt: string = nowISO()): Habit {
  const today = logicalToday(data.settings?.day_ends_at ?? 0);
  return {
    id: slugId(partial.name ?? "habit", new Set(data.habits.map((h) => h.id))),
    name: "",
    emoji: "",
    icon: "",
    color: COLOURS[data.habits.length % COLOURS.length],
    area: "",
    type: "yes_no",
    target: 1,
    unit: "",
    day_targets: {},
    source: null,
    in_tasks: true,
    circle_id: null,
    task: null,
    limit: 0,
    schedule: { kind: "daily", days: [], times: 3, every: 2 },
    time_of_day: "anytime",
    reminders: [],
    start_date: today,
    archived: false,
    intention: "",
    identity: "",
    why: "",
    notes: "",
    created_at: createdAt,
    logs: [],
    reminder_days: [],
    remind_when_behind: false,
    active_timer: null,
    history: [],
    anchor_date: null,
    end_date: null,
    ...partial,
  };
}

// ----------------------------------------------------------- mutations
//
// Everything below runs inside ``item.update`` mutators, which may be
// replayed on someone else's newer state: times and ids come in as
// arguments (made outside), and anything relative (a +1, minutes from a
// timer) is computed here from the draft.

/** Days of history one habit can hold (backend models.MAX_LOGS). */
export const MAX_LOGS = 4000;

/** Would logging ``day`` overflow the habit's history? (Check before the mutator.) */
export function logsFull(h: Habit, day: string): boolean {
  return h.logs.length >= MAX_LOGS && !h.logs.some((l) => l.day === day);
}

/** Logging a day before the start moves the start back — but the every-N-days
 *  cadence stays put (frozen in ``anchor_date``). Mirrors engine.backfill_start. */
function backfillStart(h: Habit, day: string, skipped: boolean | undefined) {
  if (h.start_date && day < h.start_date && !skipped) {
    if (!h.anchor_date) h.anchor_date = h.start_date;
    h.start_date = day;
  }
}

/** Set (or with ``entry === null`` clear) one habit's log for a day. Fields
 *  not in ``entry`` keep what the draft has (a note added elsewhere stays). */
export function writeLog(d: HabitsData, habitId: string, day: string, entry: Partial<HabitLog> | null, at: string): void {
  const h = d.habits.find((x) => x.id === habitId);
  if (!h) return;
  const prev = h.logs.find((l) => l.day === day);
  const rest = h.logs.filter((l) => l.day !== day);
  if (entry) {
    if (rest.length >= MAX_LOGS) return; // refused in the UI before we get here
    rest.push({ day, value: 1, note: "", skipped: false, reason: "", ...(prev ?? {}), src: "", at, ...entry });
    rest.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    backfillStart(h, day, entry.skipped);
  }
  h.logs = rest;
}

/** Add ``delta`` to the day's value (a count, minutes, slips) — relative, so
 *  two devices adding at once both count. Clears an emptied non-avoid day. */
export function addToLog(d: HabitsData, habitId: string, day: string, delta: number, at: string, extra: Partial<HabitLog> = {}): void {
  const h = d.habits.find((x) => x.id === habitId);
  if (!h) return;
  const prev = h.logs.find((l) => l.day === day);
  const base = prev && !prev.skipped ? prev.value : 0;
  const v = Math.max(0, Math.min(100_000, Math.round((base + delta) * 1000) / 1000));
  const note = extra.note ?? prev?.note ?? "";
  if (v <= 0 && h.type !== "avoid" && !note) {
    writeLog(d, habitId, day, null, at);
    return;
  }
  writeLog(d, habitId, day, { ...extra, value: v, skipped: false, reason: "" }, at);
}

export function getLog(h: Habit, day: string): HabitLog | undefined {
  return h.logs.find((l) => l.day === day);
}

/** Untick a day. Where another app ticked it, the person's no is kept, so that
 *  app doesn't tick it again. Mirrors actions._clear. */
export function clearDay(d: HabitsData, habitId: string, day: string, at: string): void {
  const h = d.habits.find((x) => x.id === habitId);
  const old = h?.logs.find((l) => l.day === day);
  if (!h || !old) return;
  const byApp = h.source && old.src && old.src !== "off";
  writeLog(d, habitId, day, byApp ? { value: 0, skipped: false, reason: "", src: "off" } : null, at);
}

/** One tap on a circle: a count goes up by one, minutes fill up, anything else
 *  is done or not done, and a resting habit is on again. Mirrors actions.tap_habit
 *  (the same tap in Today, Tasks and on the phone). */
export function applyTap(d: HabitsData, habitId: string, day: string, at: string): void {
  const h = d.habits.find((x) => x.id === habitId);
  if (!h) return;
  const cur = getLog(h, day);
  const n = dn(day);
  const v = configOn(h, n); // the rules that day had
  if (cur?.skipped) writeLog(d, habitId, day, null, at);
  else if (v.type === "count") addToLog(d, habitId, day, 1, at);
  else if (isMet(v, cur, n)) clearDay(d, habitId, day, at);
  else fillDay(d, habitId, day, at);
}

/** All of the day's goal, whatever it is. */
export function fillDay(d: HabitsData, habitId: string, day: string, at: string): void {
  const h = d.habits.find((x) => x.id === habitId);
  if (!h) return;
  const n = dn(day);
  const v = configOn(h, n);
  const cur = getLog(h, day);
  const live = cur && !cur.skipped ? cur.value : 0;
  const value = v.type === "avoid" ? 0 : v.type === "yes_no" ? 1 : Math.max(live, goalOn(v, day));
  writeLog(d, habitId, day, { value, skipped: false, reason: "" }, at);
}

/** Undo: the day as it was. */
export function putBack(d: HabitsData, habitId: string, day: string, before: HabitLog | undefined, at: string): void {
  writeLog(d, habitId, day, before ? { ...before, src: before.src ?? "" } : null, before?.at || at);
}

export const goalOn = (h: Habit, day: string): number => targetOn(configOn(h, dn(day)), dn(day));

// ------------------------------------------------------------- timer

/** Start a habit's duration timer (``startedAt`` made outside the mutator). */
export function startTimer(d: HabitsData, habitId: string, day: string, startedAt: string): void {
  const h = d.habits.find((x) => x.id === habitId);
  if (h && !h.active_timer) h.active_timer = { started_at: startedAt, day };
}

/** Whole minutes between a timer's start and ``stopAt`` (at least 1). */
export function timerMinutes(startedAt: string, stopAt: string): number {
  const ms = Date.parse(stopAt) - Date.parse(startedAt);
  return Number.isFinite(ms) ? Math.max(1, Math.round(ms / 60_000)) : 1;
}

/** Stop the timer and add its minutes to its day — from the draft's own
 *  timer, so a timer already stopped on another device isn't added twice. */
export function stopTimer(d: HabitsData, habitId: string, stopAt: string, keep = true): number {
  const h = d.habits.find((x) => x.id === habitId);
  const t = h?.active_timer;
  if (!h || !t) return 0;
  h.active_timer = null;
  if (!keep) return 0;
  const mins = Math.min(1440, timerMinutes(t.started_at, stopAt));
  if (!logsFull(h, t.day)) addToLog(d, habitId, t.day, mins, stopAt);
  return mins;
}

// --------------------------------------------------- editing a habit

const RULE_FIELDS = ["type", "target", "limit", "schedule", "day_targets"] as const;

function rulesKey(h: Pick<Habit, "type" | "target" | "limit" | "schedule" | "day_targets">): string {
  const s = h.schedule;
  return JSON.stringify([
    h.type,
    h.type === "yes_no" ? 1 : Number(h.target),
    h.type === "avoid" ? h.limit : 0,
    s.kind,
    s.kind === "weekdays" ? [...s.days].sort() : [],
    s.kind === "per_week" || s.kind === "per_month" ? s.times : 0,
    s.kind === "every_n_days" ? s.every : 0,
    h.type === "count" || h.type === "duration" ? Object.entries(h.day_targets ?? {}).sort() : [],
  ]);
}

export function rulesChanged(a: Habit, b: Habit): boolean {
  return rulesKey(a) !== rulesKey(b);
}

/** Does the habit have finished days that a rule change would re-judge? */
export function hasPast(h: Habit, today: string): boolean {
  const s = startOf(h);
  return s !== null && s < dn(today);
}

/** The editable fields that differ between what the editor opened with
 *  and what it saves — only these are written (others may have changed
 *  elsewhere since). */
export function changedFields(before: Habit, after: Habit): Partial<Habit> {
  const out: Partial<Habit> = {};
  const keys = Object.keys(after) as (keyof Habit)[];
  for (const k of keys) {
    if (k === "logs" || k === "history" || k === "active_timer" || k === "id" || k === "created_at") continue;
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) (out as Record<string, unknown>)[k] = structuredClone(after[k]);
  }
  return out;
}

/**
 * Apply an editor save to the draft habit: assign only ``patch``'s fields
 * and, when the rules change on a habit with past days, keep the old rules
 * as an era from ``today`` (unless ``applyToPast``). Mirrors
 * engine.note_config_change.
 */
export function applyHabitEdit(h: Habit, patch: Partial<Habit>, today: string, applyToPast: boolean): void {
  const before = { type: h.type, target: h.target, limit: h.limit, schedule: structuredClone(h.schedule), anchor_date: h.anchor_date ?? null, day_targets: { ...(h.day_targets ?? {}) } };
  Object.assign(h, patch);
  if (h.type === "yes_no") h.target = 1;
  if (h.type === "yes_no" || h.type === "avoid") h.day_targets = {};
  const touched = RULE_FIELDS.some((k) => k in patch);
  if (!touched || rulesKey(before as Habit) === rulesKey(h)) return;
  if (applyToPast) {
    h.history = [];
    return;
  }
  const start = startOf(h);
  const t = dn(today);
  if (start === null || start >= t) return;
  const anchor = h.anchor_date ?? ds(start);
  const hist = (h.history = [...(h.history ?? [])]);
  const last = hist[hist.length - 1];
  if (!(last && last.until >= today)) {
    hist.push({ ...before, until: today, anchor_date: before.anchor_date ?? anchor });
    hist.sort((a, b) => (a.until < b.until ? -1 : 1));
    while (hist.length > 60) hist.shift();
  }
  const os = before.schedule;
  const ns = h.schedule;
  if (ns.kind === "every_n_days" && (os.kind !== "every_n_days" || os.every !== ns.every)) h.anchor_date = today;
  else if (!h.anchor_date) h.anchor_date = anchor;
}

// ------------------------------------------------------------- export

function csvCell(v: string | number | boolean): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Every log of every habit as CSV — the format import_history reads back. */
export function exportCsv(data: HabitsData): string {
  const rows = [["habit", "habit_id", "date", "value", "note", "skipped", "reason"].join(",")];
  for (const h of data.habits) {
    for (const l of h.logs) rows.push([h.name, h.id, l.day, l.value, l.note, l.skipped, l.reason].map(csvCell).join(","));
  }
  return rows.join("\n") + "\n";
}

/** The habits themselves (set-up, not history) as CSV. */
export function exportHabitsCsv(data: HabitsData): string {
  const rows = [["id", "name", "type", "target", "unit", "limit", "schedule", "time_of_day", "area", "start_date", "archived", "intention"].join(",")];
  for (const h of data.habits) {
    rows.push(
      [h.id, h.name, h.type, h.target, h.unit, h.limit, describeSchedule(h), h.time_of_day, h.area, h.start_date ?? "", h.archived, h.intention].map(csvCell).join(","),
    );
  }
  return rows.join("\n") + "\n";
}

export function downloadText(name: string, text: string, type = "text/csv"): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** A light buzz, where the phone has one. */
export function buzz(pattern: number | number[] = 12): void {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* not supported */
  }
}

/** "Every evening", "Monday to Friday, in the morning", "Three times a week". */
export function describeWhen(h: Habit): string {
  const part = h.time_of_day;
  if (h.schedule.kind === "daily" && part !== "anytime") return `Every ${part}`;
  const days = describeSchedule(h);
  return part === "anytime" ? days : `${days}, in the ${part}`;
}

/** "Every evening, 20 minutes". */
export const describeHabit = (h: Habit): string => [describeWhen(h), h.type === "yes_no" ? "" : describeGoal(h)].filter(Boolean).join(", ");

/** "22:30" as people say it, in the person's own way of writing times. */
export function clock(t: string): string {
  const [h, m] = t.split(":").map(Number);
  return timeLabel(new Date(2000, 0, 1, h, m)).toLowerCase();
}
