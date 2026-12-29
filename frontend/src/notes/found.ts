/**
 * What a note says that something can be done with: a date, a person's phone
 * number, an address, a recipe, things to do. Found by rules on this device,
 * so nothing leaves it; "Look closer" is the button that lets AI read the one
 * note. Better to miss one than to be wrong: every rule asks for something
 * plain (a day *and* its month, a number that looks like a phone's).
 */
import { findAddresses } from "@/lib/addresses";
import { cleanTitle, MONTH_WORDS, parseSpan, parseWhen, WD_WORDS } from "@/lib/quickdate";

import { bodyLines, docText, type LookResult, type Note, type ProposedTask } from "./types";

export type Found = { key: string } & (
  | { kind: "event"; title: string; date: string; start: string | null; end: string | null; place: string }
  | { kind: "contact"; name: string; phone: string; email: string }
  | { kind: "place"; name: string; address: string }
  | { kind: "recipe" }
  | { kind: "tasks"; tasks: ProposedTask[] }
);

const words = (list: [string, number][], from: number) => list.map((w) => w[0]).filter((w) => w.length >= from).join("|");
const MONTHS = words(MONTH_WORDS, 3);
/** A day and its month, or a weekday's whole name, tomorrow, tonight. */
const DAY = new RegExp(
  `\\b(?:\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTHS})|(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?!\\d))\\b|\\b\\d{1,2}/\\d{1,2}/(?:20)?\\d{2}\\b|\\b(?:${words(WD_WORDS, 6)}|tomorrow|tonight)\\b`,
  "i",
);
const CLOCK = /\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\b|\b(?:[01]?\d|2[0-3]):[0-5]\d\b|\bat\s+(?:\d{1,2}|noon|midday)\b/i;
/** A line like this holds a number that isn't a phone's. */
const NOT_A_PHONE = /\b(?:pass(?:word|code)?|pin|code|wi-?fi|iban|bsb|account|acct|card|order|booking|ref(?:erence)?|tracking|invoice|policy|serial|model|barcode|licen[cs]e|abn|tax|passport|medicare)\b/i;
const PHONE = /(?<![\w./-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d{2,4}(?:[\s.-]?\d{2,4}){1,4}(?![\w/]|[.-]\d)/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const AMOUNT = /^(?:[-*•]\s*)?(?:\d+(?:[.,/]\d+)?|[½¼¾⅓⅔]|a|an|one|two|three|half)\s*(?:g|kg|ml|l|dl|cl|oz|lb|lbs|cups?|tbsp|tsp|tablespoons?|teaspoons?|pinch(?:es)?|cloves?|tins?|cans?|slices?|sprigs?|handfuls?|sticks?)\b/i;
const VERB = /^(?:call|ring|phone|email|text|book|pay|fix|send|collect|order|return|renew|cancel|clean|ask|post|print|sign|finish|wash|water|paint|move|take|bring|check|find|reply|write|plan|sort|tidy|replace|change|make an appointment)\b/i;

const pad = (n: number) => String(n).padStart(2, "0");
const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hhmm = (min: number) => `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`;

/** Stays the same while the words do, so a "no" is remembered. */
const keyOf = (kind: string, s: string) => `${kind}:${s.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 60)}`;

/** The first letter big, the rest as written. */
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The name beside a number or an address, without the words around it. */
function nameIn(line: string, without: string[], title: string): string {
  let s = line;
  for (const w of without) if (w) s = s.replace(w, " ");
  s = s
    .replace(/\b(?:call|ring|phone|tel|telephone|mobile|mob|cell|number|no|contact|email|e-mail|address|at|on|is|or|lives|new)\b[.:]*/gi, " ")
    .replace(/[():;|–—]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // A long line is about more than a name: then the note's own says it.
  if (title && s.split(" ").length > 8) return cap(title.trim().slice(0, 80));
  s = s
    .split(/\s*[,.](?:\s+|$)/)
    .map((x) => x.replace(/^[\s'’-]+|[\s'’-]+$/g, ""))
    .find((x) => x.length > 1 && /[a-z]/i.test(x)) ?? "";
  if (s.length < 2 || s.split(" ").length > 5 || !/[a-z]/i.test(s)) s = title.trim();
  return cap(s.slice(0, 80));
}

/** The note's lines: what is written, and what isn't ticked off yet. */
function linesOf(n: Note): string[] {
  const out: string[] = [];
  if (n.kind === "list") out.push(...n.items.filter((i) => !i.checked).map((i) => i.text));
  else for (const l of bodyLines(n.body_doc, n.items)) out.push(...(l.item ? (l.item.checked ? [] : [l.item.text]) : docText({ type: "doc", content: [l.block] }).split("\n")));
  return out.map((l) => l.trim()).filter(Boolean);
}

/** "Call the vet on Thursday at 3pm" → what to do, and when. */
function taskOf(line: string, base: string): ProposedTask {
  const w = parseWhen(line, base);
  const title = w.due ? cleanTitle(w.rest) : line;
  return title.length < 3 ? { title: line, due: null, time: null } : { title: cap(title), due: w.due, time: w.time };
}

/** Every line that could be a thing to do, for "Make tasks" from the menu. */
export function taskLines(n: Note, now = new Date()): ProposedTask[] {
  return linesOf(n).slice(0, 50).map((l) => taskOf(l, local(now)));
}

export function isRecipe(n: Note, lines = linesOf(n)): boolean {
  if (n.shopping) return false;
  const amounts = lines.filter((l) => AMOUNT.test(l)).length;
  const steps = lines.some((l) => /^(?:method|instructions|directions|steps)\b/i.test(l)) || lines.some((l) => /\b(?:preheat|simmer|bake|whisk|fry|boil|roast|stir|knead)\b/i.test(l));
  const heading = lines.some((l) => /^ingredients\b/i.test(l));
  return (amounts >= 3 && steps) || (heading && (steps || amounts >= 2));
}

/** What can be done with this note, a few at most, without those you said no to. */
export function findIn(n: Note, now = new Date()): Found[] {
  if (n.shopping || n.trashed_at) return [];
  const lines = linesOf(n);
  const today = local(now);
  // "Tomorrow" is the day after it was written, not after it is read.
  const wrote = new Date(n.updated_at);
  const base = Number.isNaN(wrote.getTime()) || wrote > now ? today : local(wrote);
  const out: Found[] = [];
  const off = new Set(n.found_off ?? []);
  const add = (f: Found) => {
    if (!off.has(f.key) && !out.some((x) => x.key === f.key)) out.push(f);
  };

  if (isRecipe(n, lines)) {
    add({ key: "recipe:", kind: "recipe" });
    return out; // "Bake 20 minutes at 200" is no appointment
  }

  // The name of a note often is what the date is for ("Dentist" / "Thursday 3pm").
  const first = n.title.trim();
  for (const line of [first, ...lines]) {
    if (!line || line.length > 300) continue;

    const places = findAddresses(line, 2);
    let inEvent = false;
    if (DAY.test(line)) {
      const span = parseSpan(` ${line} `);
      const w = parseWhen(span.rest, base);
      if (w.due && w.due >= today && !w.repeat) {
        let title = cleanTitle(w.rest);
        for (const p of places) title = title.replace(p, " ");
        title = title.replace(/\s+/g, " ").replace(/^[\s:,.–—-]+|[\s:,.–—-]+$|\s+(?:at|on|from)$/gi, "");
        if (title.length < 3 || title.split(" ").length > 12) title = first && first !== line ? first : title;
        const start = span.range ? hhmm(span.range.from) : CLOCK.test(line) ? w.time : null;
        inEvent = !!title && places.length > 0;
        if (title) add({ key: keyOf("event", line), kind: "event", title: cap(title.slice(0, 120)), date: w.due, start, end: span.range ? hhmm(span.range.to) : null, place: places[0] ?? "" });
      }
    }

    // The address of something on a day goes into the calendar with it.
    for (const address of inEvent ? places.slice(1) : places) add({ key: keyOf("place", address), kind: "place", name: nameIn(line, [address], first === line ? "" : first) || address, address });

    const email = EMAIL.exec(line)?.[0] ?? "";
    let phone = "";
    if (!NOT_A_PHONE.test(line)) {
      for (const m of line.replace(EMAIL, " ").matchAll(PHONE)) {
        const digits = m[0].replace(/\D/g, "");
        // A year, a price or a date isn't one: it starts with + or 0 or ( and is long enough.
        if (digits.length >= 8 && digits.length <= 15 && /^[+0(1]/.test(m[0]) && !/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(m[0]) && !/^(?:19|20)\d{2}[-.]/.test(m[0])) {
          phone = m[0].trim();
          break;
        }
      }
    }
    if (phone || email) {
      const name = nameIn(line, [phone, email, ...places], first === line ? "" : first);
      if (name) add({ key: keyOf("contact", phone || email), kind: "contact", name, phone, email });
    }
  }

  const todo = lines.filter((l) => VERB.test(l));
  if (todo.length >= 2) add({ key: "tasks:", kind: "tasks", tasks: todo.map((l) => taskOf(l, base)) });
  return out.slice(0, 6);
}

/** What the model saw in the note, as the same buttons. */
export function fromLook(r: LookResult, now = new Date()): Found[] {
  const today = local(now);
  const out: Found[] = [];
  for (const d of r.dates) if (d.date >= today) out.push({ key: keyOf("event", `${d.title} ${d.date}`), kind: "event", title: d.title, date: d.date, start: d.start, end: d.end, place: d.place });
  for (const p of r.people) out.push({ key: keyOf("contact", p.phone || p.email || p.name), kind: "contact", name: p.name, phone: p.phone, email: p.email });
  for (const p of r.places) out.push({ key: keyOf("place", p.address), kind: "place", name: p.name || p.address, address: p.address });
  if (r.recipe) out.push({ key: "recipe:", kind: "recipe" });
  if (r.tasks.length) out.push({ key: "tasks:", kind: "tasks", tasks: r.tasks.map((t) => ({ title: t.title, due: t.due, time: null })) });
  return out;
}
