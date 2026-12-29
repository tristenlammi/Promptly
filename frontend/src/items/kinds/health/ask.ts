import type { AskPage } from "@/components/ask/context";

import { countryFor, lineFor } from "./lines";
import { midName, rowWords } from "./say";
import type { HealthData } from "./types";
import { rowsOf } from "./watch";
import { nowISO } from "./zone";

/**
 * What Health tells the Ask panel. The examples are questions about their own
 * records only: one touch on them can never write anything down.
 */
export function askHealth(fileId: string, data?: HealthData, name = "Health"): AskPage {
  return { app: "health", open: { name, ref: { kind: "item", id: fileId } }, ideas: data ? questions(data) : ["What changed this month?", "How am I sleeping?", "What should I ask my doctor?"] };
}

/** Up to three worth asking, from what's really there. */
export function questions(data: HealthData): string[] {
  const now = nowISO();
  const today = now.slice(0, 10);
  const out: string[] = [];
  const been = [...data.appointments].reverse().find((a) => a.at < now);
  if (been && data.readings.some((r) => r.at < been.at)) {
    const month = new Date(`${been.at.slice(0, 10)}T12:00:00`).toLocaleDateString("en-GB", { month: "long" });
    out.push(`What changed since my ${been.who || month} visit?`);
  }
  const felt = new Map<string, number>();
  for (const s of data.symptoms.slice(-200)) felt.set(s.name, (felt.get(s.name) ?? 0) + 1);
  const often = [...felt].sort((a, b) => b[1] - a[1])[0];
  if (often && often[1] >= 3) out.push(rowsOf(data, "sleep").length >= 14 ? `Do short nights come before my ${plural(often[0])}?` : `When do I get my ${plural(often[0])}?`);
  // One result that has been outside its range, over the years.
  const outside = [...data.labs].reverse().find((l) => l.value !== null && ((l.ref_low !== null && l.value < l.ref_low) || (l.ref_high !== null && l.value > l.ref_high)));
  const any = outside ?? [...data.labs].reverse().find((l) => data.labs.filter((x) => x.test === l.test).length > 1);
  if (any) out.push(`How has my ${midName(any.test)} changed over the years?`);
  if (data.appointments.some((a) => !a.done && a.at > now)) out.push("What should I ask at my next visit?");
  const line = lineFor(data, countryFor(data), today);
  for (const m of data.settings.today_tiles) {
    if (out.length >= 3) break;
    const w = rowWords(data, m, today, line);
    if (w?.value) out.push(m === "sleep" ? "How have I slept this month?" : `How has my ${w.name.toLowerCase()} been this month?`);
  }
  return out.length ? out.slice(0, 3) : ["What can you tell me from what's written down here?"];
}

const plural = (name: string) => {
  const n = name.toLowerCase();
  return /^(headache|migraine|cramp|cold|stomach ache)$/.test(n) ? `${n}s` : n;
};
