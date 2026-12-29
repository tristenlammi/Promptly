/** Times to pick from, for "bring it back then" and "send it then". */

export interface Choice {
  label: string;
  when: Date;
}

function at(from: Date, hour: number, days: number): Date {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d;
}

/** This evening while it's still ahead, tomorrow, and Monday. On a Sunday tomorrow
 *  is Monday already, so there it's the weekend after. */
export function laterChoices(now = new Date()): Choice[] {
  const toMonday = (8 - now.getDay()) % 7 || 7;
  const toSaturday = (6 - now.getDay() + 7) % 7 || 7;
  return [
    ...(now.getHours() < 17 ? [{ label: "This evening", when: at(now, 18, 0) }] : []),
    { label: "Tomorrow morning", when: at(now, 8, 1) },
    toMonday === 1 ? { label: "Saturday", when: at(now, 9, toSaturday) } : { label: "Monday", when: at(now, 8, toMonday) },
  ];
}

/** For an email that goes by itself: mornings, when people read. */
export function sendChoices(now = new Date()): Choice[] {
  const toMonday = (8 - now.getDay()) % 7 || 7;
  return [
    ...(now.getHours() < 16 ? [{ label: "This evening", when: at(now, 18, 0) }] : []),
    { label: "Tomorrow morning", when: at(now, 8, 1) },
    ...(toMonday === 1 ? [] : [{ label: "Monday morning", when: at(now, 8, toMonday) }]),
  ];
}

/** "8 am", "6:30 pm" */
export function clock(when: Date): string {
  const minutes = when.getMinutes();
  const h = when.getHours();
  return `${h % 12 || 12}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}

function dayGap(when: Date, now: Date): number {
  return Math.round((new Date(when.getFullYear(), when.getMonth(), when.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
}

/** In a sentence: "today at 6 pm", "tomorrow at 8 am", "on Monday at 8 am", "on 14 Jan at 9 am". */
export function whenWords(when: Date, now = new Date()): string {
  const days = dayGap(when, now);
  if (days === 0) return `today at ${clock(when)}`;
  if (days === 1) return `tomorrow at ${clock(when)}`;
  if (days > 1 && days < 7) return `on ${when.toLocaleDateString("en", { weekday: "long" })} at ${clock(when)}`;
  const year = when.getFullYear() === now.getFullYear() || days < 200 ? "" : ` ${when.getFullYear()}`;
  return `on ${when.getDate()} ${when.toLocaleDateString("en", { month: "short" })}${year} at ${clock(when)}`;
}

/** Beside a choice: "Wed 8 am", "4 Jan, 8 am". */
export function hintWords(when: Date, now = new Date()): string {
  const days = dayGap(when, now);
  if (days === 0) return clock(when);
  if (days < 3) return `${when.toLocaleDateString("en", { weekday: "short" })} ${clock(when)}`;
  return `${when.getDate()} ${when.toLocaleDateString("en", { month: "short" })}, ${clock(when)}`;
}

/** How long ago, in a sentence: "6 days ago". */
export function daysAgo(iso: string, now = new Date()): string {
  const days = -dayGap(new Date(iso), now);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  return `${Math.round(days / 7)} weeks ago`;
}

/** What a datetime-local box wants. */
export function forInput(d: Date): string {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
