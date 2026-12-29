import { shown } from "./labs";
import type { OwnLine } from "./lines";
import { allMetrics, metricDef } from "./metrics";
import { dayWords, rowWords, type RowWords } from "./say";
import type { HealthData, LabResult } from "./types";
import { allRows } from "./watch";

/*
 * What there is to press under an answer in the Ask panel: show it, keep it as
 * a question for the doctor, remind me. Which one thing an answer is about
 * comes from the names in it, by rules, so the buttons are always right about
 * where they lead and never depend on what a model wrote.
 */

export type Subject = { lab: LabResult; name: string; metric?: undefined } | { metric: string; name: string; lab?: undefined };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The test or number this answer is mostly about, or null. */
export function subjectOf(data: HealthData, answer: string): Subject | null {
  const text = answer.toLowerCase();
  const all: { s: Subject; name: string }[] = [];
  const seen = new Set<string>();
  for (const l of [...data.labs].sort((a, b) => (a.day < b.day ? 1 : -1))) {
    const k = l.test.trim().toLowerCase();
    if (k.length > 1 && !seen.has(k)) all.push({ s: { lab: l, name: l.test }, name: k });
    seen.add(k);
  }
  const rows = allRows(data);
  for (const m of allMetrics(data)) if (rows[m.id]?.length && !seen.has(m.label.toLowerCase())) all.push({ s: { metric: m.id, name: m.label }, name: m.label.toLowerCase() });
  let best: { s: Subject; n: number; at: number; len: number } | null = null;
  for (const { s, name } of all) {
    const hits = [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${esc(name)}(?![\\p{L}\\p{N}])`, "gu"))];
    if (!hits.length) continue;
    const c = { s, n: hits.length, at: hits[0].index ?? 0, len: name.length };
    // Named most often; then the longer name ("LDL cholesterol", not "cholesterol"); then the first.
    if (!best || c.n > best.n || (c.n === best.n && (c.len > best.len || (c.len === best.len && c.at < best.at)))) best = c;
  }
  return best?.s ?? null;
}

/** What to ask the doctor about a number, from the numbers themselves. */
export function questionOf(mid: string, w: RowWords): string {
  const name = w.name.toLowerCase();
  if (mid === "bp") return `My blood pressure at home is ${w.value} on average. Is that where you want it?`;
  if (/^(Down|Up) /.test(w.second)) return `My ${name} is ${w.second.charAt(0).toLowerCase()}${w.second.slice(1)}, at ${w.value}. Is that all right?`;
  return `My ${name} is usually around ${w.value}. Is that all right?`;
}

export const labQuestion = (l: LabResult, today: string) => `${l.test} was ${shown(l)}${l.value !== null && l.unit ? ` ${l.unit}` : ""} on ${dayWords(l.day, today)}. Should we do anything about it?`;

/** Not a thing to take to a doctor on its own. */
export const NO_QUESTION = new Set(["mood", "energy", "steps", "water", "exercise"]);

export function doctorQuestion(data: HealthData, s: Subject, today: string, line: OwnLine): string | null {
  if (s.lab) return labQuestion(s.lab, today);
  if (NO_QUESTION.has(s.metric) || !metricDef(data, s.metric)) return null;
  const w = rowWords(data, s.metric, today, line);
  return w?.value ? questionOf(s.metric, w) : null;
}
