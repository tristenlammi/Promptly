/**
 * Reading and writing times in words: the one box on the Clock page, and
 * what's said about a timer or an alarm. The Android app does the same
 * (``ClockWords.kt``); both are tested with ``words.cases.json``.
 */

/** Monday is 1, Sunday 7, as the server has them. */
export type Day = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type Typed =
  | { kind: "timer"; ms: number; name: string }
  /** ``tomorrow``: not today, even if the time is still to come. */
  | { kind: "alarm"; hour: number; minute: number; days: Day[]; name: string; tomorrow: boolean };

export const LONGEST_MS = 24 * 3_600_000;
export const WEEKDAYS: Day[] = [1, 2, 3, 4, 5];
export const WEEKEND: Day[] = [6, 7];
export const EVERY_DAY: Day[] = [1, 2, 3, 4, 5, 6, 7];

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90,
};
const UNIT = "(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)";
const LENGTH = new RegExp(`(?<![\\d:.])(\\d+(?:[.,]\\d+)?)\\s*${UNIT}(?![a-z])`, "g");
const HALF_HOUR = /\b(?:half an hour|(?:a |1\/2 )?half hour)\b/g;
const AND_A_HALF = /\b(?:(an?|\d+)\s+(hours?|minutes?|mins?)\s+and\s+a\s+half|(\d+)\s+and\s+a\s+half\s+(hours?|minutes?|mins?))\b/g;
const COUNTED = /\b(\d{1,2}):(\d\d):(\d\d)\b/g;
const TIME = /(?<![\d:.])(\d{1,2})(?:[:.](\d\d))?\s*(a\.?m\.?|p\.?m\.?)?(?![\d:a-z])/;
const FILLER =
  "(?:set|start|wake me(?: up)?|a|an|the|my|for|at|on|of|in|and|please|every|each|tomorrow|tonight|this|morning|afternoon|evening|day|days|daily|everyday|weekdays?|weekends?|o'?clock)";
const FIRST = new RegExp(`^${FILLER}\\b\\s*`);
const LAST = new RegExp(`\\s*\\b${FILLER}$`);
const PAST = /\b(\d{1,2}|half|quarter)\s+(past|to)\s+(\d{1,2})\b/g;
// The start of a day's name is enough, but not "sunscreen" or "wedding".
const DAYS: [Day, RegExp][] = (
  [[1, "mon(?:days?)?"], [2, "tue(?:s|sdays?)?"], [3, "wed(?:s|nesdays?)?"], [4, "thu(?:rs?|rsdays?)?"], [5, "fri(?:days?)?"], [6, "sat(?:urdays?)?"], [7, "sun(?:days?)?"]] as [Day, string][]
).map(([d, r]) => [d, new RegExp(`\\b${r}\\b`, "g")]);

/** "eggs 7 min", "1h 20", "half an hour", "6:15 weekdays", "gym 6pm mon wed". Null: neither. */
export function read(typed: string, twentyFour = false): Typed | null {
  const s = typed.toLowerCase().trim().replace(/[a-z]+/g, (w) => (Object.hasOwn(NUMBERS, w) ? String(NUMBERS[w]) : w));
  const t = timer(s) ?? (s.search(LENGTH) >= 0 ? null : alarm(s, twentyFour));
  return t && { ...t, name: asTyped(t.name, typed) };
}

/** With the capitals it was typed with. */
function asTyped(name: string, typed: string): string {
  const at = name ? typed.toLowerCase().indexOf(name) : -1;
  return cap(at < 0 ? name : typed.slice(at, at + name.length));
}

function timer(s: string): Typed | null {
  let ms = 0;
  const unit = (u: string) => (u[0] === "h" ? 3_600_000 : u[0] === "m" ? 60_000 : 1000);
  const rest = s
    .replace(COUNTED, (_m, h: string, m: string, sec: string) => ((ms += +h * 3_600_000 + +m * 60_000 + +sec * 1000), " "))
    .replace(AND_A_HALF, (_m, n1?: string, u1?: string, n2?: string, u2?: string) => ((ms += ((parseInt(n1 ?? n2 ?? "", 10) || 1) + 0.5) * unit(u1 ?? u2 ?? "h")), " "))
    .replace(HALF_HOUR, () => ((ms += 1_800_000), " "))
    // "an hour", "a minute"
    .replace(/\ban?\s+(hour|minute)\b/g, (_m, u: string) => ((ms += unit(u)), " "))
    // "1h 20": what follows the hours is minutes.
    .replace(/(\d+)\s*(?:h|hrs?|hours?)\s*(?:and\s+)?(\d{1,2})(?!\s*[a-z:.\d])/g, (_m, h: string, m: string) => ((ms += +h * 3_600_000 + +m * 60_000), " "))
    .replace(LENGTH, (_m, n: string, u: string) => ((ms += parseFloat(n.replace(",", ".")) * unit(u)), " "));
  const whole = Math.round(ms / 1000) * 1000;
  return whole >= 1000 && whole <= LONGEST_MS ? { kind: "timer", ms: whole, name: nameIn(rest) } : null;
}

const two = (n: number) => String(n).padStart(2, "0");

function alarm(typed: string, twentyFour: boolean): Typed | null {
  const s = typed
    .replace(PAST, (_m, w: string, way: string, h: string) => {
      const n = w === "half" ? 30 : w === "quarter" ? 15 : +w;
      const hour = +h;
      return way === "past" ? `${hour}:${two(n)}` : `${((hour + 11) % 12) + (hour > 12 ? 12 : 0)}:${two(60 - n)}`.replace(/^0:/, "12:");
    })
    .replace(/\b(?:12 )?(?:noon|midday)\b/g, "12:00 pm")
    .replace(/\b(?:12 )?midnight\b/g, "12:00 am");
  const m = TIME.exec(s);
  if (!m) return null;
  let hour = +m[1];
  const minute = +(m[2] ?? 0);
  const half = m[3]?.[0] ?? "";
  if (hour > 23 || minute > 59 || (half && (hour < 1 || hour > 12))) return null;
  const late = /\b(?:tonight|evening|afternoon)\b/.test(s);
  const early = /\bmorning\b/.test(s);
  if (half === "p") hour = (hour % 12) + 12;
  else if (half === "a") hour %= 12;
  else if (hour > 12 || hour === 0 || m[1].startsWith("0")) { /* as it's written */ }
  else if (late) hour = (hour % 12) + 12;
  else if (early) hour %= 12;
  // Nobody means four in the morning without saying so.
  else if (!twentyFour && hour <= 4) hour += 12;
  const rest = s.slice(0, m.index) + s.slice(m.index + m[0].length);
  const says = (r: RegExp) => rest.search(r) >= 0;
  const days = says(/\bweekdays?\b/)
    ? WEEKDAYS
    : says(/\bweekends?\b/)
      ? WEEKEND
      : says(/\b(?:every ?day|daily|each day)\b/)
        ? EVERY_DAY
        : DAYS.filter(([, r]) => says(r)).map(([d]) => d);
  const name = DAYS.reduce((n, [, r]) => n.replace(r, " "), rest);
  return { kind: "alarm", hour, minute, days: [...days], name: nameIn(name), tomorrow: /\btomorrow\b/.test(rest) };
}

function nameIn(rest: string): string {
  let n = rest.replace(/\b(?:timer|alarm)\b/g, " ").replace(/[,;:.!?]+/g, " ").trim().replace(/\s+/g, " ");
  for (;;) {
    const less = n.replace(FIRST, "").replace(LAST, "").trim();
    if (less === n) return n.slice(0, 60);
    n = less;
  }
}

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/* ------------------------------------------------------------ saying it */

/** Any Monday, for the names of days. */
const dayDate = (d: Day) => new Date(2024, 0, d);
export const dayName = (d: Day, how: "long" | "short" | "narrow" = "short") => dayDate(d).toLocaleDateString(undefined, { weekday: how });
export const dayOf = (t: Date): Day => (t.getDay() || 7) as Day;

/** "Weekdays", "Mon, Wed", "Once". */
export function daysWords(days: Day[]): string {
  const is = (all: Day[]) => days.length === all.length && all.every((d) => days.includes(d));
  if (!days.length) return "Once";
  if (is(EVERY_DAY)) return "Every day";
  if (is(WEEKDAYS)) return "Weekdays";
  if (is(WEEKEND)) return "Weekends";
  return [...days].sort().map((d) => dayName(d)).join(", ");
}

/** "today", "tomorrow", "on Friday". */
export function whichDay(day: Date, now: Date): string {
  const start = (d: Date, plus = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus).getTime();
  if (start(day) === start(now)) return "today";
  if (start(day) === start(now, 1)) return "tomorrow";
  return "on " + day.toLocaleDateString(undefined, { weekday: "long" });
}

/** "in 25 min", "in 13 h 45 min", then the day: "tomorrow", "on Friday". */
export function ahead(at: number, now: number): string {
  const min = Math.floor((at - now + 59_999) / 60_000);
  if (min < 60) return `in ${min} min`;
  if (min < 1440) return `in ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
  return whichDay(new Date(at), new Date(now));
}

/** "7 minutes", "1 hour 20 minutes", "45 seconds". */
export function length(ms: number): string {
  const s = Math.floor(ms / 1000);
  const n = (x: number, w: string) => (x ? `${x} ${w}${x === 1 ? "" : "s"}` : "");
  return [n(Math.floor(s / 3600), "hour"), n(Math.floor(s / 60) % 60, "minute"), s >= 3600 ? "" : n(s % 60, "second")].filter(Boolean).join(" ") || "0 seconds";
}

/** "7 min", "1 h 20 min": for a timer with no name. */
export function short(ms: number): string {
  const s = Math.floor(ms / 1000);
  const n = (x: number, w: string) => (x ? `${x} ${w}` : "");
  return [n(Math.floor(s / 3600), "h"), n(Math.floor(s / 60) % 60, "min"), s < 3600 ? n(s % 60, "s") : ""].filter(Boolean).join(" ") || "0 min";
}

/** What's left, as a clock shows it: 8:31, 1:20:00. */
export function counted(ms: number): string {
  const s = Math.ceil(Math.max(0, ms) / 1000);
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** 1:05.3, for the stopwatch. */
export function tenths(ms: number): string {
  const t = Math.floor(ms / 100);
  const h = Math.floor(t / 36_000);
  const m = Math.floor(t / 600);
  return `${h ? `${h}:${two(m % 60)}` : m}:${two(Math.floor(t / 10) % 60)}.${t % 10}`;
}
