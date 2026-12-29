/** Days and times, the way people say them. */
const DAY = 86_400_000;
const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "Today", "Tomorrow", "Saturday", "Saturday 14 March". */
export function dayWords(day: Date, now: Date = new Date()): string {
  const days = Math.round((start(day) - start(now)) / DAY);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  if (days > 1 && days < 7) return day.toLocaleDateString(undefined, { weekday: "long" });
  return day.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", ...(day.getFullYear() === now.getFullYear() || days < 200 ? {} : { year: "numeric" }) });
}

/** The start of a plan, "YYYY-MM-DD" (a whole day) or a moment, as a Date. */
export function planDate(start: string, allDay: boolean): Date {
  if (!allDay) return new Date(start);
  const [y, m, d] = start.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function planWhen(start: string, allDay: boolean, now?: Date): string {
  const d = planDate(start, allDay);
  return allDay ? dayWords(d, now) : `${dayWords(d, now)}, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}
