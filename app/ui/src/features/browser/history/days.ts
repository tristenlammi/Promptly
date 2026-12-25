import type { Line, Span } from "./api";

/** A page on one day: when it was last visited then, and how often. */
export interface Visit extends Line {
  key: string;
  times: number;
  span: Span;
}

export interface Day {
  from: number;
  name: string;
  visits: Visit[];
}

const midnight = (at: number, days = 0): number => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
};

const nameOf = (from: number, now: number): string => {
  const d = new Date(from);
  const day = d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
  return from === midnight(now) ? `Today, ${day}` : from === midnight(now, -1) ? `Yesterday, ${day}` : day;
};

/** The visits by day, the newest first, and a page once on each. */
export function byDay(lines: Line[], now: number): Day[] {
  const days = new Map<number, Map<number, Visit>>();
  for (const l of lines) {
    const from = midnight(l.at);
    const day = days.get(from) ?? new Map<number, Visit>();
    days.set(from, day);
    const had = day.get(l.page);
    if (had) had.times++;
    else day.set(l.page, { ...l, key: `${from} ${l.page}`, times: 1, span: { page: l.page, from, to: midnight(l.at, 1) } });
  }
  return [...days].map(([from, visits]) => ({ from, name: nameOf(from, now), visits: [...visits.values()] }));
}
