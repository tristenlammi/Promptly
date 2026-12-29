/*
 * One line, typed or said, into a purchase: "lunch 14.50", "14.50 lunch
 * yesterday", "petrol 82.10 shell". Read here, on the device, so it never
 * waits. The server reads it the same way (backend/.../budget/say.py);
 * backend/tests/data/budget_say.json holds both to the same answers.
 */
import { addDays, parseDay } from "@/items/ui";

import { merchantKey } from "./logic";
import type { BudgetData } from "./types";

/** Words to kind, tried in this order. The same list as kinds.py. */
const WORDS: [string, string][] = [
  ["kids", "schools?|swim|swimming|nappies|nappy|toys?|kids|daycare|childcare|kindy|babysitter|uniform"],
  ["gifts", "gifts?|presents?|birthday|flowers|donation|charity|wedding"],
  ["groceries", "grocer\\w*|aldi|woolies|woolworths|coles|iga|costco|supermarket|markets?|butcher|bread|milk|fruit|veg\\w*|eggs|nappies"],
  ["eating_out", "coffees?|lunch|dinner|breakfast|brunch|cafes?|café|restaurant|thai|pizza|takeaway|bakery|beers?|wine|pub|bar|sushi|burgers?|kebab|maccas|mcdonalds|kfc|gyg|snacks?|guzman|bws|dan murphys?|liquorland|ice ?cream|uber eats|doordash|menulog"],
  ["getting_around", "fuel|petrol|diesel|bp|shell|ampol|caltex|trains?|translink|bus|tram|ferry|opal|myki|go card|uber|taxi|cab|didi|parking|tolls?|linkt|tyres?|car|rego|mechanic|bike|flights?"],
  ["home", "bunnings|ikea|garden|paint|plumber|electrician|lamp|furniture|home|rent|mortgage|power|electricity|gas|water|internet|cleaner|cleaning|mitre 10"],
  ["health", "chemist|doctor|gp|dentist|physio|pharmacy|priceline|health|medicine|script|psych\\w*|optometrist|glasses|gym|haircut|hairdresser|barber|vet"],
  ["shopping", "kmart|big w|officeworks|uniqlo|harvey norman|good guys|target|myer|clothes|shoes|\\w*boots|jacket|shirts?|pants|jeans|dress|socks|amazon|ebay|jb|shopping|phone case|headphones"],
  ["fun", "movies?|cinemas?|zoo|books?|games?|concert|tickets?|fun|netflix|spotify|stan|disney|museum|bowling|golf|holiday|hotel|airbnb|camping|steam"],
];
const L = "(?<![\\p{L}\\p{N}_])";
const R = "(?![\\p{L}\\p{N}_])";
const KINDS = WORDS.map(([k, w]) => ({ k, any: new RegExp(`${L}(?:${w})${R}`, "iu"), all: new RegExp(`^(?:${w})$`, "iu") }));
const FORMS = /\b(uber eats|ice cream|phone case)\b/gi;

/** The kind these words belong to, or null when they say nothing. */
export function kindOf(text: string, known?: Set<string>): string | null {
  const s = text || "";
  const forms = s.match(FORMS);
  const hit = (forms && KINDS.find((x) => forms.some((f) => x.all.test(f)))) || KINDS.find((x) => x.any.test(s));
  return hit && (!known || known.has(hit.k)) ? hit.k : null;
}

const AMOUNT = /(?<![\w.,-])(\$|aud ?)?\s?(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:[.,]\d{1,2})?)(k)?(?![\w.,-]*\d)(?!-)\s*(dollars?|bucks|aud)?(?![\w%])/gi;
const WEEKDAY = /\b(?:last |on |this )?(mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\b/i;
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const AGO = /\b(\d{1,2}|two|three|four|five|six) days ago\b/i;
const NUMBER: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6 };
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b";
/** 5/12 · 24 dec, the 24th of december · dec 24 · the 24th */
const DATE = new RegExp(`\\b(?:on )?(?:the )?(?<![\\d.,$-])(?:(\\d{1,2})/(\\d{1,2})(?:/\\d{2,4})?\\b|(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH}|${MONTH} (\\d{1,2})(?:st|nd|rd|th)?\\b(?![.,]\\d)|(\\d{1,2})(?:st|nd|rd|th)\\b)`, "i");
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const IN = /\b(refund(?:ed)?|got|received|sold|paid me|payday|salary|wages|cashback|money in|pay(?:cheque|check)?)\b/i;
const PAY = /\b(got paid|payday|salary|wages|my pay|pay(?:cheque|check))\b|^\s*pay\b/i;
const EDGE = /^(?:(?:i|we|spent|paid|bought|got|received|for|at|on|from|the|a|an|some|just|was|cost|dollars?|bucks|today|add|refund(?:ed)?)\b\s*)+|(?:\s*\b(?:for|at|on|from|the|a|was|cost|today|and|to|of)\b)+$/gi;
const ASKS = /\?\s*$|^\s*(?:how|what|whats|what's|can|could|did|do|are|is|when|will|where|why|who|which|should|show|tell)\b/i;
const NAMES: Record<string, string> = { groceries: "Groceries", eating_out: "Eating out", getting_around: "Getting around", home: "Home", kids: "Kids", health: "Health", shopping: "Shopping", fun: "Fun", gifts: "Gifts", misc: "Other" };

export const isQuestion = (text: string) => ASKS.test(text || "");

const cut = (s: string, m: RegExpMatchArray) => `${s.slice(0, m.index)} ${s.slice(m.index! + m[0].length)}`;

/** [the day it names, the text without it] */
function dayOf(text: string, today: string): [string, string] {
  let m = text.match(/\byesterday\b/i);
  if (m) return [addDays(today, -1), cut(text, m)];
  m = text.match(AGO);
  if (m) return [addDays(today, -(NUMBER[m[1].toLowerCase()] ?? Number(m[1]))), cut(text, m)];
  m = text.match(DATE);
  if (m) {
    const d = Number(m[1] ?? m[3] ?? m[6] ?? m[7]);
    const named = m[4] ?? m[5];
    const mo = m[2] ? Number(m[2]) : named ? MONTHS.indexOf(named.slice(0, 3).toLowerCase()) + 1 : null;
    const [ty, tm] = today.split("-").map(Number);
    for (let back = 0; back < 13; back++) {
      const i = mo === null ? ty * 12 + tm - 1 - back : (ty - back) * 12 + mo - 1;
      const y = Math.floor(i / 12);
      const mm = mo ?? (i % 12) + 1;
      const real = mm >= 1 && mm <= 12 && d >= 1 && d <= new Date(y, mm, 0).getDate();
      if (!real) {
        if (mo !== null && back) break;
        continue;
      }
      const got = `${y}-${String(mm).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      if (got <= today) return [got, cut(text, m)];
    }
    return [today, text];
  }
  m = text.match(WEEKDAY);
  if (m) {
    const w = DAYS.indexOf(m[1].toLowerCase().slice(0, 3));
    const now = (parseDay(today).getDay() + 6) % 7;
    return [addDays(today, -((now - w + 7) % 7 || 7)), cut(text, m)];
  }
  return [today, text];
}

function centsOf(num: string, k?: string): number {
  const s = /^\d+,\d{1,2}$/.test(num) ? num.replace(",", ".") : num.replace(/,/g, "");
  const c = Math.round(Number(s) * 100);
  return k ? c * 1000 : c;
}

export interface Line {
  name: string;
  /** Below zero = spent. */
  amount_cents: number;
  date: string;
  /** Null: the words don't tell. */
  kind: string | null;
}

/** The purchase in a line, or null when it isn't one (no amount, or a question). */
export function readLine(text: string, today: string, learned?: Map<string, string>, known?: Set<string>): Line | null {
  const s = (text || "").trim().replace(/\s+/g, " ").slice(0, 200);
  if (!s || isQuestion(s)) return null;
  const [date, rest] = dayOf(s, today);
  const hits = [...rest.matchAll(AMOUNT)].filter((m) => centsOf(m[2], m[3]) > 0);
  if (!hits.length) return null;
  // "2 coffees 9.50": the one with a $ or cents, else the last.
  const m = hits.find((h) => h[1] || h[4]) ?? hits.find((h) => /[.,]/.test(h[2])) ?? hits[hits.length - 1];
  const cents = centsOf(m[2], m[3]);
  const words = cut(rest, m);
  const refund = /\brefund(ed)?\b/i.test(words);
  const pay = PAY.test(words) && !refund;
  const moneyIn = refund || pay || (IN.test(words) && !/\bgot (?!paid)(?!.*\bfrom\b)/i.test(words));
  const trim = (x: string) => x.replace(/^[ ,.;:\-+=]+|[ ,.;:\-+=]+$/g, "");
  let name = trim(words.replace(/\s+/g, " "));
  for (let prev = ""; prev !== name; ) {
    prev = name;
    name = trim(name.replace(EDGE, ""));
  }
  if (pay && /^((got )?paid|pay|)$/i.test(name)) name = "Pay";
  let kind: string | null = pay ? "salary" : null;
  if (!kind) {
    kind = (name && learned && learnedFor(learned, name)) || null;
    if (!kind && !(moneyIn && !refund)) kind = kindOf(name);
  }
  if (moneyIn && !refund && !pay) kind = "other_income";
  if (known && kind && !known.has(kind)) kind = null;
  if (!name) name = refund ? "Refund" : moneyIn ? "Money in" : (NAMES[kind ?? ""] ?? "Purchase");
  name = name[0].toUpperCase() + name.slice(1);
  return { name: name.slice(0, 120), amount_cents: moneyIn ? cents : -cents, date, kind };
}

const learnt = new WeakMap<object, Map<string, string>>();

/** What each shop was last sorted into by hand or by a rule. */
export function learnedKinds(data: BudgetData): Map<string, string> {
  const hit = learnt.get(data.transactions);
  if (hit) return hit;
  const last = new Map<string, string>();
  const out = new Map<string, string>();
  for (const t of data.transactions) {
    if (!t.category_id || (t.category_by !== "user" && t.category_by !== "rule") || t.splits?.length) continue;
    const k = merchantKey(t.payee);
    if (k && (last.get(k) ?? "") <= t.date) {
      last.set(k, t.date);
      out.set(k, t.category_id);
    }
  }
  learnt.set(data.transactions, out);
  return out;
}

export function learnedFor(learned: Map<string, string>, payee: string): string | null {
  const words = merchantKey(payee).split(" ");
  for (let n = words.length; n > 0; n--) {
    const k = words.slice(0, n).join(" ");
    if (n === 1 && k.length < 4) break;
    const hit = learned.get(k);
    if (hit) return hit;
  }
  return null;
}
