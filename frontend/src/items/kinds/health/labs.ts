import type { HealthData, LabResult } from "./types";
import { autoFlag } from "./forms";
import { dayWords } from "./say";

/*
 * Reading a result: where it is in the range the lab itself printed for it.
 * Nothing here knows what a test means, and numbers in different units are
 * never held against each other.
 */

const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
/** "µ" is two different letters, and labs use both. */
const unitKey = (u: string) => key(u).replace(/\s/g, "").replace(/μ/g, "µ").replace(/^ug\//, "µg/");
export const sameUnit = (a: LabResult, b: LabResult): boolean => unitKey(a.unit) === unitKey(b.unit);

export const outside = (l: LabResult): boolean => !["", "normal"].includes(autoFlag(l));

export const shown = (l: LabResult): string => (l.value !== null ? l.value.toLocaleString(undefined, { maximumFractionDigits: 4 }) : l.value_text);

export function rangeWords(l: LabResult): string {
  const n = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 4 });
  if (l.ref_low !== null && l.ref_high !== null) return `${n(l.ref_low)} to ${n(l.ref_high)}`;
  if (l.ref_low !== null) return `${n(l.ref_low)} or more`;
  return l.ref_high !== null ? `up to ${n(l.ref_high)}` : "";
}

/** Every time this test was done, the newest first. */
export function historyOf(data: HealthData, l: LabResult): LabResult[] {
  return data.labs.filter((x) => key(x.test) === key(l.test)).sort((a, b) => ((a.day + (a.time ?? "")) < (b.day + (b.time ?? "")) ? 1 : -1));
}

/** Where it is on a small bar, 0 to 100, and where the lab's range lies on it. */
export function gauge(l: LabResult): { at: number; from: number; to: number } | null {
  const v = l.value;
  if (v === null || (l.ref_low === null && l.ref_high === null)) return null;
  if (l.ref_low !== null && l.ref_high !== null && l.ref_high <= l.ref_low) return null;
  const lo = l.ref_low ?? 0;
  const hi = l.ref_high ?? (lo > 0 ? lo * 2.4 : lo + 1);
  const span = hi - lo || 1;
  // A range from 30 to 300 on a straight bar would squeeze every low one into its end.
  const log = l.ref_low !== null && l.ref_low > 0 && l.ref_high !== null && hi / lo > 8;
  const from = l.ref_low !== null ? lo - span * 0.3 : Math.min(0, v);
  const to = l.ref_high !== null ? hi + span * 0.3 : hi;
  const f = (x: number) => (log ? Math.log(Math.max(x, lo * 0.05) / (lo * 0.45)) / Math.log((hi * 1.6) / (lo * 0.45)) : (x - from) / (to - from));
  const pct = (x: number) => Math.min(96, Math.max(4, f(x) * 100));
  return { at: pct(v), from: l.ref_low !== null ? pct(lo) : 0, to: l.ref_high !== null ? pct(hi) : 100 };
}

/** "Below the range this lab uses (30 to 300), and up from 22 in June." */
export function labWords(data: HealthData, l: LabResult, today: string): string {
  const before = historyOf(data, l).find((x) => x.day < l.day);
  const range = rangeWords(l);
  const flag = autoFlag(l);
  let then = "";
  if (before && before.value !== null && l.value !== null) {
    if (!sameUnit(before, l)) then = "The one before was in another unit, so the two can't be held side by side.";
    else {
      const was = `${shown(before)} on ${dayWords(before.day, today)}`;
      then = before.value === l.value ? `the same as on ${dayWords(before.day, today)}` : `${l.value > before.value ? "up" : "down"} from ${was}`;
    }
  }
  const where = l.value !== null && l.ref_low !== null && l.value < l.ref_low ? "Below" : l.value !== null && l.ref_high !== null && l.value > l.ref_high ? "Above" : range && l.value !== null ? "Inside" : "";
  const first = where ? `${where} the range this lab uses (${range})` : flag === "low" || flag === "high" ? `The lab marked this one as ${flag}` : flag === "abnormal" ? "The lab marked this one as not normal" : l.value !== null ? "The lab gave no range with it" : "";
  const parts = [then && !then.startsWith("The") && first ? `${first}, ${where === "Inside" || !where ? "" : "and "}${then}.` : first ? `${first}.` : "", then.startsWith("The") ? then : !first && then ? `${then.charAt(0).toUpperCase()}${then.slice(1)}.` : ""];
  if (flag === "critical") parts.push("The lab marked it as critical. If nobody has called you about it yet, call your doctor or clinic today.");
  else if (!["", "normal"].includes(flag)) parts.push("What it means for you is a question for your doctor.");
  return parts.filter(Boolean).join(" ");
}

export interface Report {
  day: string;
  rows: LabResult[];
  /** "Iron studies", or "Test results" when it was more than one thing. */
  title: string;
  files: { id: string; name: string }[];
  source: string;
}

/** All results, by the day they were taken, the newest first. */
export function reports(data: HealthData): Report[] {
  const days = new Map<string, LabResult[]>();
  for (const l of data.labs) days.set(l.day, [...(days.get(l.day) ?? []), l]);
  return [...days.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([day, rows]) => {
      const panels = [...new Set(rows.map((r) => r.panel.trim()).filter(Boolean))];
      const files = new Map(rows.filter((r) => r.source_file_id).map((r) => [r.source_file_id as string, r.source || "The report"]));
      return { day, rows, title: panels.length === 1 && rows.every((r) => r.panel.trim() === panels[0]) ? panels[0] : "Test results", files: [...files].map(([id, name]) => ({ id, name })), source: [...new Set(rows.filter((r) => !r.source_file_id).map((r) => r.source).filter(Boolean))].join(", ") };
    });
}
