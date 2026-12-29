/**
 * The one line to write anything: what it could be, said back as a button.
 * "Oat milk and limes" is for the shopping list, "call the vet Thursday 3pm"
 * is a reminder, "Packing: passport, charger" is a list; anything else is a
 * note. Only offered: without a tap on the button it becomes a note.
 */
import { cleanTitle, parseWhen } from "@/lib/quickdate";

import { aisleOf } from "./aisles";
import type { ReminderIn, ReminderRepeat } from "./types";

export type Offer =
  | { kind: "shopping"; items: string[] }
  | { kind: "reminder"; title: string; reminder: ReminderIn }
  | { kind: "list"; title: string; items: string[] }
  /** Asked, not told: look for the answer in your notes. */
  | { kind: "ask"; question: string };

const pad = (n: number) => String(n).padStart(2, "0");
export const localDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const BUY = /^(?:please\s+)?(?:buy|get|grab|pick up|we need|need|we're out of|out of|add)\s+(?:some\s+|more\s+)?/i;
const TO_LIST = /\s+(?:to|on)\s+(?:the|my|our)\s+shopping(?:\s+list)?\s*$/i;
const QUESTION = /^(?:what|where|when|who|whose|which|how|why|did|do|does|is|are|was|were|can|has|have)\b/i;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "oat milk, 2 limes and fish & chips" → three things. */
export function parts(text: string): string[] {
  return text
    .split(/\s*(?:[,;\n]|\s+and\s+|\s+plus\s+)\s*/i)
    .map((p) => p.trim().replace(/^(?:and|some|a|an|the)\s+/i, "").replace(/[.!]+$/, ""))
    .filter(Boolean)
    .map(cap);
}

export const isQuestion = (text: string) => {
  const t = text.trim();
  return t.length > 5 && (/\?$/.test(t) || (QUESTION.test(t) && t.split(/\s+/).length >= 3));
};

export function offersFor(text: string, now = new Date()): Offer[] {
  const t = text.trim();
  if (t.length < 2 || t.length > 400) return [];
  const out: Offer[] = [];

  if (/\?$/.test(t)) return [{ kind: "ask", question: t }];

  const title = /^([^:\n]{2,60})(?::\s*|\n)(.+)$/s.exec(t);
  // "Camping 2027: tent, chairs" has a title; in "swimming 4:30, bring towels" that colon is a time.
  if (title && !/\d:\d/.test(t.slice(title[1].length - 1, title[1].length + 2))) {
    const items = parts(title[2]);
    if (items.length >= 2) return [{ kind: "list", title: cap(title[1].trim()), items }];
  }

  const said = TO_LIST.test(t);
  const words = t.replace(TO_LIST, "");
  const buys = parts(words.replace(BUY, ""));
  const short = buys.every((b) => b.split(/\s+/).length <= 5 && b.length <= 60);
  const food = buys.filter((b) => aisleOf(b) !== "other").length;
  const shop = buys.length > 0 && short && (said || (BUY.test(t) ? food > 0 : food === buys.length));

  const w = parseWhen(t, localDay(now));
  if (w.due) {
    const what = cleanTitle(w.rest);
    const freq = w.repeat && w.repeat.interval === 1 ? (w.repeat.freq as ReminderRepeat) : null;
    if (what.length >= 2) out.push({ kind: "reminder", title: cap(what), reminder: { due: w.due, time: w.time, repeat: freq } });
  } else if (shop) out.push({ kind: "shopping", items: buys });
  if (!w.due && !shop && buys.length >= 3 && short) out.push({ kind: "list", title: "", items: buys });
  return out;
}
