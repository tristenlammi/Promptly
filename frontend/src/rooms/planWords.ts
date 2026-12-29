/**
 * "Dinner at ours Saturday at 6?" → Saturday, 6 in the evening, "Dinner at
 * ours". Plain rules on this device: nobody's words go anywhere, and no AI
 * reads them. It only fills in a form that you then check, so it would rather
 * find nothing than guess wildly.
 */

export interface PlanWords {
  /** YYYY-MM-DD, in the reader's own days. */
  day: string;
  /** HH:MM, or null when no time was named. */
  time: string | null;
  /** The words themselves, as they were written ("Saturday at 6"). */
  said: string;
  /** What's left of the message, to call the plan. May be empty. */
  title: string;
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];

const pad = (n: number) => String(n).padStart(2, "0");
const key = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const plus = (d: Date, days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

interface Hit<T> {
  value: T;
  at: number;
  end: number;
}

/** The first match that ``read`` accepts. */
function first<T>(text: string, re: RegExp, read: (m: RegExpExecArray) => T | null): Hit<T> | null {
  const g = new RegExp(re.source, "gi");
  for (let m = g.exec(text); m; m = g.exec(text)) {
    const value = read(m);
    if (value !== null) return { value, at: m.index, end: m.index + m[0].length };
    if (m[0] === "") g.lastIndex++;
  }
  return null;
}

function monthOf(word: string): number {
  const w = word.toLowerCase().replace(/\.$/, "");
  return MONTHS.findIndex((m) => m === w || (w.length >= 3 && m.slice(0, 3) === w) || (w === "sept" && m === "september"));
}

/** "We may 12": without its capital it's a word like any other. */
const wordNotMonth = (w: string) => /^(?:may|mar|march)$/.test(w);

const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

function dated(now: Date, day: number, month: number): string | null {
  let d = new Date(now.getFullYear(), month, day);
  if (d.getMonth() !== month || day < 1) return null;
  // Said in December about January: the one that's coming.
  if (d.getTime() < plus(now, -31).getTime()) d = new Date(now.getFullYear() + 1, month, day);
  return d.getTime() < plus(now, 0).getTime() ? null : key(d);
}

function findDay(text: string, now: Date): (Hit<string> & { tonight?: boolean }) | null {
  const hits: (Hit<string> & { tonight?: boolean })[] = [];
  const add = (h: Hit<string> | null, tonight = false) => h && hits.push({ ...h, tonight });

  add(first(text, /\b(?:the )?day after tomorrow\b/, () => key(plus(now, 2))));
  add(first(text, /\b(?:tomorrow|tmrw|tomoz)\b/, () => key(plus(now, 1))));
  add(first(text, /\btonight\b/, () => key(now)), true);
  add(first(text, /\b(?:today|this (?:morning|afternoon|arvo|evening))\b/, () => key(now)));
  add(
    first(text, /\b(?:on |this )?(?:the )?(next )?weekend\b/, (m) => {
      const until = (6 - now.getDay() + 7) % 7;
      return key(plus(now, until + (m[1] ? 7 : 0)));
    }),
  );
  add(
    first(text, /\b(last |past |every |on |this |next )?(sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(day|days)?\b/, (m) => {
      const lead = (m[1] ?? "").trim().toLowerCase();
      if (lead === "last" || lead === "past" || lead === "every" || m[3]?.toLowerCase() === "days") return null;
      const word = m[2].toLowerCase();
      // "We sat in the sun": the short ones need something that says "day".
      if (!m[3] && !lead && !/^\s*(?:at |the |\d|night|morning|arvo|afternoon|evening|lunch|dinner)/i.test(text.slice(m.index + m[0].length))) return null;
      if (!m[3] && /^(sun|sat|wed)$/.test(word) && lead !== "next" && lead !== "on" && lead !== "this" && m[2][0] !== m[2][0].toUpperCase()) return null;
      const want = DAYS.findIndex((d) => d.startsWith(word.slice(0, 3)));
      let until = (want - now.getDay() + 7) % 7 || 7;
      // "Next Saturday" is the one after this week's (a week starts Monday).
      if (lead === "next" && until <= (7 - now.getDay()) % 7) until += 7;
      return key(plus(now, until));
    }),
  );
  add(first(text, new RegExp(`\\b(?:on )?(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH}\\b`), (m) => (m[2] === "may" ? null : dated(now, Number(m[1]), monthOf(m[2])))));
  add(first(text, new RegExp(`\\b(?:on )?${MONTH}\\.? (?:the )?(\\d{1,2})(?:st|nd|rd|th)?\\b(?!:)`), (m) => (wordNotMonth(m[1]) ? null : dated(now, Number(m[2]), monthOf(m[1])))));
  add(
    first(text, /\b(?:on )?the (\d{1,2})(?:st|nd|rd|th)\b/, (m) => {
      const n = Number(m[1]);
      if (n < 1 || n > 31) return null;
      for (let i = 0; i < 3; i++) {
        const d = new Date(now.getFullYear(), now.getMonth() + i, n);
        if (d.getDate() === n && d.getTime() >= plus(now, 0).getTime()) return key(d);
      }
      return null;
    }),
  );
  // The one named first; the longer of two at the same place.
  return hits.sort((a, b) => a.at - b.at || b.end - a.end)[0] ?? null;
}

/** 1 to 7 without am or pm is the afternoon; 8 to 11 the morning. */
const guess = (h: number, tonight: boolean) => (h >= 13 || h === 12 || h === 0 ? h : tonight || h <= 7 ? h + 12 : h);

function findTime(text: string, tonight: boolean): Hit<string> | null {
  const hits: Hit<string>[] = [];
  const add = (h: Hit<string> | null) => h && hits.push(h);
  const make = (h: number, m: number) => (h <= 23 && m <= 59 ? `${pad(h)}:${pad(m)}` : null);
  const NUM = `(\\d{1,2}|${NUMBERS.slice(1).join("|")})`;
  const num = (w: string) => (/^\d/.test(w) ? Number(w) : NUMBERS.indexOf(w.toLowerCase()));

  add(
    first(text, /\b(?:at |from |around |about |@ ?)?(\d{1,2})(?:[:.](\d{2}))? ?(a|p)\.?m\b\.?/, (m) => {
      const h = Number(m[1]);
      if (h < 1 || h > 12) return null;
      return make((h % 12) + (m[3].toLowerCase() === "p" ? 12 : 0), Number(m[2] ?? 0));
    }),
  );
  if (!hits.length) {
    add(first(text, /\b(?:at |from |around |about )?half (?:past )?(\d{1,2}|[a-z]+)\b/, (m) => (num(m[1]) >= 1 && num(m[1]) <= 12 ? make(guess(num(m[1]), tonight) % 24, 30) : null)));
    add(first(text, /\b(?:at |from |around |about |@ ?)?([01]?\d|2[0-3]):([0-5]\d)\b/, (m) => make(m[1].length === 2 && m[1][0] === "0" ? Number(m[1]) : guess(Number(m[1]), tonight), Number(m[2]))));
    add(first(text, new RegExp(`\\b(?:at |from |around |about )?${NUM} o'?clock\\b`), (m) => (num(m[1]) >= 1 && num(m[1]) <= 12 ? make(guess(num(m[1]), tonight), 0) : null)));
    // "At 6" is a time; "at 6 Beach Road" or "at 6 of them" isn't.
    add(first(text, new RegExp(`\\b(?:at|from|around|@) ?${NUM}\\b(?=\\s*(?:$|[?!.,:;)](?!\\d)|for\\b|then\\b|on\\b|to\\b|till\\b|until\\b|and\\b|or\\b|sharp\\b|today\\b|tonight\\b|tomorrow\\b|this\\b|next\\b|${DAYS.join("\\b|")}\\b))`), (m) => (num(m[1]) >= 1 && num(m[1]) <= 23 ? make(guess(num(m[1]), tonight), 0) : null)));
    add(first(text, /\b(?:at )?(?:noon|midday)\b/, () => "12:00"));
    add(first(text, /\b(?:in the |this )?morning\b/, () => "09:00"));
    add(first(text, /\b(?:at |for )?lunch(?:time)?\b/, () => "12:30"));
    add(first(text, /\b(?:in the |this )?(?:afternoon|arvo)\b/, () => "14:00"));
    add(first(text, /\b(?:in the |this )?evening\b/, () => "18:00"));
    if (tonight) add(first(text, /\btonight\b/, () => "18:00"));
  }
  return hits[0] ?? null;
}

const OPENERS = /^(?:(?:hey|hi|ok(?:ay)?|so|and|but|everyone|all|guys|also)[,!]? +)*(?:let'?s (?:do |have |go (?:to )?)?|shall we (?:do |have )?|should we (?:do |have )?|how about (?:we )?|what about |can we (?:do |have )?|could we (?:do |have )?|do (?:you|we) want to |want to |who'?s (?:up|in) for |who wants )/i;
const QUESTION = /^(?:what|when|where|why|how|which|are|is|do|does|did|will|would|can|could|has|have)\b/i;
const LOOSE = /(?:\s+|^)(?:on|at|from|for|by|this|next|the|around|about|in)$/i;

function titleOf(text: string, cuts: Hit<string>[]): string {
  let s = text;
  for (const c of [...cuts].sort((a, b) => b.at - a.at)) s = `${s.slice(0, c.at)} \u0000 ${s.slice(c.end)}`;
  // The sentence the day was in; the words on either side of the day.
  const line = s.split(/[\n.!;]+/).find((x) => x.includes("\u0000")) ?? s;
  let t = line.replace(/\s*\u0000\s*/g, "\u0000").replace(/\?.*$/s, "").trim();
  const parts = t.split("\u0000").map((x) => x.replace(/^[\s,:)(-]+|[\s,:)(-]+$/g, ""));
  t = parts.find((x) => x.replace(OPENERS, "").trim().length > 2) ?? "";
  t = t.replace(OPENERS, "").trim();
  while (LOOSE.test(t)) t = t.replace(LOOSE, "").trim();
  // "What are we doing" is a question, not what it's called.
  if (QUESTION.test(t) || t.length < 3 || t.split(/\s+/).length > 8) return "";
  return t[0].toUpperCase() + t.slice(1);
}

/** The day (and time) a message names, or null: most messages name none. */
export function planWords(body: string, now: Date = new Date()): PlanWords | null {
  const text = body
    .replace(/```[\s\S]*?```|`[^`]*`|https?:\/\/\S+/g, (m) => " ".repeat(m.length))
    .replace(/[’‘]/g, "'")
    .slice(0, 2000);
  const day = findDay(text, now);
  if (!day) return null;
  // A time is looked for outside the day's own words ("the 6th").
  const rest = text.slice(0, day.at) + " ".repeat(day.end - day.at) + text.slice(day.end);
  const after = text.slice(day.end);
  const time = (/^ night\b/i.test(after) ? { value: "18:00", at: day.end + 1, end: day.end + 6 } : null) ?? findTime(day.tonight || /\bthis\b/i.test(text.slice(day.at, day.end)) ? text : rest, !!day.tonight);
  const cuts: Hit<string>[] = [day, ...(time && (time.at >= day.end || time.end <= day.at) ? [time] : [])];
  const said = [...cuts].sort((a, b) => a.at - b.at).map((c) => text.slice(c.at, c.end).trim()).join(" ");
  return { day: day.value, time: time?.value ?? null, said, title: titleOf(text, cuts) };
}
