/** Times as the person has them set: 12 or 24 hours. */
import { uses12h } from "@/calendar/dates";

import { hourIn } from "./cities";

/** "6:30" and "am"; on a 24-hour clock "06:30" and nothing. */
export function parts(hour: number, minute: number, as12 = uses12h()): [string, string] {
  const m = String(minute).padStart(2, "0");
  return as12 ? [`${hour % 12 || 12}:${m}`, hour < 12 ? "am" : "pm"] : [`${String(hour).padStart(2, "0")}:${m}`, ""];
}

export const timeWords = (hour: number, minute: number) => parts(hour, minute).join(" ").trim();

/** "4:45 pm", here or in another zone. */
export function clockTime(at: number, zone: string | null = null): string {
  const h = hourIn(zone, at);
  return timeWords(Math.floor(h), Math.round((h % 1) * 60));
}
