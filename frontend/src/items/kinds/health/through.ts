import { addDays, fmtTime } from "@/items/ui/format";

import type { Stage, Through } from "./api";
import type { HealthData } from "./types";
import { rowsOf } from "./watch";

/*
 * A day and a night as they went, turned into what can be drawn. Times are
 * minutes: of the day from midnight, of a night from when it began. All on
 * the clock of where it was.
 */

export const DAY = 1440;
export const LANES: Stage[] = ["awake", "rem", "light", "deep"];
export const STAGE_NAME: Record<Stage, string> = { awake: "Awake", rem: "REM", light: "Light", deep: "Deep" };

/** "3:32 pm" for a minute of the day; also for one before or after it. */
export const clock = (min: number) => {
  const m = ((Math.round(min) % DAY) + DAY) % DAY;
  return fmtTime(`2026-01-02T${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
};
export const minuteOf = (iso: string) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));

export interface Block {
  id: Stage;
  from: number;
  to: number;
  /** Something was known right before it, so a line may lead here. */
  joined: boolean;
}

/** The phases in minutes from when the night began; what nobody knows is left out. */
export function blocksOf(through: Through): { blocks: Block[]; total: number } {
  const blocks: Block[] = [];
  let at = 0;
  let known = false;
  for (const [what, seconds] of through) {
    const to = at + seconds / 60;
    if (what !== "gap" && to > at) blocks.push({ id: what, from: at, to, joined: known });
    known = what !== "gap";
    at = to;
  }
  return { blocks, total: at };
}

export interface Mark {
  at: number;
  says: string;
}

/** Under a night: when it began and ended, and whole hours between that have room. */
export function nightMarks(start: number, total: number, room = 0.2): Mark[] {
  const out: Mark[] = [{ at: 0, says: clock(start) }];
  for (let m = Math.ceil(start / 180) * 180; m < start + total; m += 180) {
    const at = m - start;
    if (at - out[out.length - 1].at >= total * room && total - at >= total * room) out.push({ at, says: clock(m) });
  }
  return [...out, { at: total, says: clock(start + total) }];
}

/** Where the line goes: a point for every so many minutes that have anything, in pieces where the watch was off. */
export function pieces(values: number[], step: number, apart = 20): { at: number; v: number }[][] {
  const out: { at: number; v: number }[][] = [];
  let last = -Infinity;
  for (let i = 0; i < values.length; i += step) {
    const some = values.slice(i, i + step).filter(Boolean);
    if (!some.length) continue;
    const at = Math.min(values.length - 1, i + (step - 1) / 2);
    if (at - last > Math.max(apart, step * 1.5)) out.push([]);
    out[out.length - 1].push({ at, v: some.reduce((a, b) => a + b, 0) / some.length });
    last = at;
  }
  return out;
}

/** The minute nearest to ``at`` that was measured, if there's one near. */
export function nearest(values: number[], at: number, far = 20): number | null {
  for (let d = 0; d <= far; d++) {
    if (values[at - d]) return at - d;
    if (values[at + d]) return at + d;
  }
  return null;
}

export interface Stretch {
  from: number;
  to: number;
  what: string;
  hue: "sleep" | "move";
}

/** When they slept and moved that day, as far as it's known. */
export function stretches(data: HealthData, day: string): Stretch[] {
  const out: Stretch[] = [];
  for (const r of rowsOf(data, "sleep")) {
    const end = r.at.slice(0, 10);
    if (!r.bed || !r.value || (end !== day && end !== addDays(day, 1))) continue;
    const bed = r.bed.slice(0, 10);
    const from = bed < day ? 0 : bed === day ? minuteOf(r.bed) : DAY;
    const to = end === day ? minuteOf(r.at) : DAY;
    if (to > from) out.push({ from, to, what: "Asleep", hue: "sleep" });
  }
  for (const r of rowsOf(data, "exercise")) if (r.at.slice(0, 10) === day && r.value) out.push({ from: minuteOf(r.at), to: Math.min(DAY, minuteOf(r.at) + r.value), what: r.what || "Exercise", hue: "move" });
  return out.sort((a, b) => a.from - b.from);
}

/** "a walk", "an open water swim", "yoga". */
export const aMove = (what: string) => {
  const w = what.toLowerCase();
  return ["exercise", "strength", "weights", "intervals", "yoga", "dance", "australian football", "american football"].includes(w) ? w : `${"aeiou".includes(w[0]) ? "an" : "a"} ${w}`;
};

/** The days there's a heart rate of, the oldest first. */
export function heartDays(data: HealthData, today: string): string[] {
  return [...new Set([...rowsOf(data, "heart"), ...rowsOf(data, "resting_hr")].map((r) => r.at.slice(0, 10)).filter((d) => d <= today))].sort();
}
