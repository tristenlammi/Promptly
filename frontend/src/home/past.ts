import type { HomeEntity, Past, Span } from "@/api/home";

import { stateWords } from "./words";

/** What a device's graph is and says. Plain functions; ``PastGraph`` draws it, the server thins it (``home/history.py``). */

const STEPS = ["light", "switch", "input_boolean", "fan", "humidifier", "remote", "binary_sensor", "cover", "valve", "lock", "media_player"];

/** A line, bars for a meter, or when it was on or open; ``null`` when there's nothing to draw of it. */
export function pastKind(e: HomeEntity): Past["kind"] | null {
  if (e.domain === "sensor") return e.tot ? "bars" : e.unit || (e.state !== "" && Number.isFinite(Number(e.state))) ? "line" : null;
  if (e.domain === "climate") return typeof e.x?.cur === "number" ? "line" : null;
  return STEPS.includes(e.domain) ? "steps" : null;
}
/** How far back it can be looked at. When something was on is only kept for some days. */
export const spansFor = (e: HomeEntity): Span[] => (pastKind(e) === "steps" ? ["day", "week"] : ["day", "week", "month"]);
export const SPAN_WORDS: Record<Span, string> = { day: "24 hours", week: "1 week", month: "1 month" };

/** A value of this device, in words: "21.4°", "52%", "1,340 W". */
export function numberWords(e: HomeEntity, v: number): string {
  if (e.domain === "climate" || e.cls === "temperature") return `${Math.round(v * 10) / 10}°`;
  const size = Math.abs(v);
  const digits = e.unit === "%" || size >= 100 ? 0 : size >= 10 ? 1 : 2;
  const n = v.toLocaleString([], { maximumFractionDigits: digits });
  return e.unit === "%" ? `${n}%` : e.unit ? `${n} ${e.unit}` : n;
}

/** What it is while it's on, and while it isn't. */
export function onWords(e: HomeEntity): [string, string] {
  if (e.domain === "lock") return ["Unlocked", "Locked"];
  if (e.domain === "cover" || e.domain === "valve") return ["Open", "Closed"];
  if (e.domain === "binary_sensor") return [stateWords({ ...e, online: true, state: "on" }), stateWords({ ...e, online: true, state: "off" })];
  return ["On", "Off"];
}

/** A line is never squeezed closer than this: a fifth of a degree is no mountain. */
export const leastSpan = (e: HomeEntity) => (e.domain === "climate" || e.cls === "temperature" ? 3 : e.unit === "%" ? 12 : Math.max(Math.abs(Number(e.state)) * 0.06 || 1, 0.001));

/** With what it says right now at the end, which the server's copy may not have yet. */
export function withNow(e: HomeEntity, past: Past): Past {
  if (past.range !== "day" || past.kind === "bars" || past.points.length === 0 || !e.online) return past;
  const now = past.kind === "steps" ? null : e.domain === "climate" ? e.x?.cur : e.state === "" ? undefined : Number(e.state);
  if (typeof now !== "number" || !Number.isFinite(now)) return past;
  const last = past.points[past.points.length - 1];
  if (last[0] >= past.end && last[1] === now) return past;
  const low: [number, number] | null | undefined = past.low && now < past.low[1] ? [past.end, now] : past.low;
  const high: [number, number] | null | undefined = past.high && now > past.high[1] ? [past.end, now] : past.high;
  return { ...past, points: [...past.points.filter((p) => p[0] < past.end), [past.end, now]], low, high };
}

/** The average over the time shown: a value counts for as long as it was so. */
export function average(past: Past): number | null {
  let [sum, over] = [0, 0];
  past.points.forEach(([t, v], i) => {
    if (v === null) return;
    const by = past.step || Math.max(1, (past.points[i + 1]?.[0] ?? past.end) - t);
    sum += v * by;
    over += by;
  });
  return over > 0 ? sum / over : null;
}

/** "It goes back 3 days so far", when that is less than was asked. */
export function shortWords(past: Past): string {
  if (past.from === null) return "";
  const span = past.end - past.start;
  if (past.from - past.start < span * 0.08) return "";
  const hours = Math.max(1, Math.round((past.end - past.from) / 3600));
  const far = hours < 36 ? `${hours} hour${hours === 1 ? "" : "s"}` : `${Math.round(hours / 24)} days`;
  return `It goes back ${far} so far.`;
}
