import { guessPicture } from "./pictures";
import type { Habit, HabitType, RuleName, Schedule, TimeOfDay } from "./types";

/*
 * "Read 20 minutes every evening" → a habit. Worked out here, as it's typed:
 * what can't be read stays in the name, and everything can be changed after.
 */

export interface Said {
  name: string;
  type: HabitType;
  target: number;
  unit: string;
  schedule: Schedule;
  time_of_day: TimeOfDay;
  reminders: string[];
  /** "After lunch": when it hangs on something else in the day. */
  intention: string;
  icon: string;
  /** What another app may already know. */
  follows: RuleName | null;
}

const N: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30 };
const NUM = `(\\d+(?:[.,]\\d+)*k?|${Object.keys(N).join("|")})`;
const num = (s: string) => N[s.toLowerCase()] ?? (/k$/i.test(s) ? parseFloat(s.replace(",", ".")) * 1000 : parseFloat(/^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".")));

const DAYS = ["mon(?:day)?s?", "tue(?:s|sday)?s?", "wed(?:nesday)?s?", "thu(?:r|rs|rsday)?s?", "fri(?:day)?s?", "sat(?:urday)?s?", "sun(?:day)?s?"];
const DAY = `(?:${DAYS.join("|")})`;
const UNITS = "glass(?:es)?|cups?|bottles?|pages?|chapters?|steps?|words?|servings?|portions?|pieces?|km|kilometres?|kilometers?|miles?|lit(?:re|er)s?|reps?|sets?|laps?|push-?ups?|sit-?ups?|squats?|grams?|g|ml|times";

const pad = (n: number) => String(n).padStart(2, "0");
const partOf = (clock: string): TimeOfDay => (clock < "12:00" ? "morning" : clock < "18:00" ? "afternoon" : "evening");

export function understand(text: string): Said {
  let rest = ` ${text.trim().replace(/\s+/g, " ")} `;
  /** Takes the first match out of the text. */
  const take = (re: RegExp): RegExpExecArray | null => {
    const m = re.exec(rest);
    if (m) rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`;
    return m;
  };
  const rx = (s: string) => new RegExp(`\\b${s}(?![\\w-])`, "i");

  let type: HabitType = "yes_no";
  let target = 1;
  let unit = "";
  let part: TimeOfDay = "anytime";
  let intention = "";
  const reminders: string[] = [];
  let schedule: Schedule = { kind: "daily", days: [], times: 3, every: 2 };

  // Giving something up: the name says so, and there's nothing to count.
  const giveUp = /^\s*(?:please )?(no|not?|stop|quit|give up|giving up|avoid|don'?t|cut out|without)\s+(?=\S)/i.exec(rest);

  // How often.
  const often = take(rx(`(?:(once|twice)|${NUM}\\s*(?:x|times))\\s+(?:a|per|each|every)\\s+(day|week|month)`));
  if (often) {
    const k = Math.max(1, Math.round(often[1] ? (often[1].toLowerCase() === "once" ? 1 : 2) : num(often[2])));
    const per = often[3].toLowerCase();
    if (per === "day") {
      if (k > 1) [type, target, unit] = ["count", k, "times"];
    } else schedule = { ...schedule, kind: per === "week" ? "per_week" : "per_month", times: Math.min(k, per === "week" ? 7 : 31) };
  } else if (take(rx("(?:on )?mon(?:day)?s? ?(?:to|-|–) ?fri(?:day)?s?"))) schedule = { ...schedule, kind: "weekdays", days: [0, 1, 2, 3, 4] };
  else if (take(rx("every (?:other|second) day"))) schedule = { ...schedule, kind: "every_n_days", every: 2 };
  else {
    const every = take(rx(`every ${NUM} days`));
    const days = every ? null : take(rx(`(?:(?:on|every|each)\\s+)?(${DAY}(?:\\s*(?:,|and|&|\\+)\\s*(?:and\\s+)?${DAY})*)`));
    if (every) schedule = { ...schedule, kind: "every_n_days", every: Math.max(2, Math.round(num(every[1]))) };
    else if (days) {
      const said = days[1].toLowerCase().split(/\s*(?:,|and|&|\+)\s*/).filter(Boolean);
      const list = [...new Set(said.map((d) => DAYS.findIndex((re) => new RegExp(`^${re}$`).test(d))))].filter((d) => d >= 0).sort();
      schedule = { ...schedule, kind: "weekdays", days: list };
    } else if (take(rx("(?:on |every |each )?(?:week ?days?|work(?:ing)? ?days?)"))) schedule = { ...schedule, kind: "weekdays", days: [0, 1, 2, 3, 4] };
    else if (take(rx("(?:on |at |every |each )?(?:the )?weekends?"))) schedule = { ...schedule, kind: "weekdays", days: [5, 6] };
    else if (take(rx("(?:every|each|a) week|weekly"))) schedule = { ...schedule, kind: "per_week", times: 1 };
    else if (take(rx("(?:every|each|a) month|monthly"))) schedule = { ...schedule, kind: "per_month", times: 1 };
  }

  // What time.
  const at = take(/\bat (\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?![\w:.]*\d)/i);
  const noon = at ? null : take(rx("at (noon|midday)"));
  const when = take(rx("(?:(?:every|each|in the|at|this) )?(mornings?|afternoons?|evenings?|nights?|lunch ?time|bed ?time)"));
  if (when) {
    const w = when[1].toLowerCase();
    part = w.startsWith("morning") ? "morning" : /^(afternoon|lunch)/.test(w) ? "afternoon" : "evening";
  }
  const cue = take(/\b(before|after|with|when i|while) (i )?((?:my |the )?(?:bed|breakfast|lunch|dinner|tea|work|school|shower|coffee|wake up|get up|get home|get into bed|brush my teeth|brushing my teeth|waking up|waking))\b/i);
  if (cue) {
    intention = cue[0][0].toUpperCase() + cue[0].slice(1).toLowerCase();
    if (part === "anytime") part = /breakfast|wak|get up|shower|coffee/i.test(cue[3]) ? "morning" : /lunch|school/i.test(cue[3]) ? "afternoon" : "evening";
  }
  if (at || noon) {
    let h = at ? Number(at[1]) : 12;
    const m = at?.[2] ?? "00";
    const half = (at?.[3] ?? "").toLowerCase()[0];
    if (half === "p" && h < 12) h += 12;
    else if (half === "a" && h === 12) h = 0;
    else if (!half && h < 12 && (part === "evening" || part === "afternoon" || h < 6)) h += 12;
    if (h < 24 && Number(m) < 60) {
      reminders.push(`${pad(h)}:${m}`);
      if (part === "anytime") part = partOf(reminders[0]);
    }
  }
  take(rx("(?:every|each|per) (?:single )?day|daily|a day|per day"));

  // How much.
  if (type === "yes_no" && !giveUp) {
    const half = take(rx("(?:for )?half an hour"));
    const long = half ? null : take(rx(`(?:for )?${NUM}[- ]?(minutes?|mins?|hours?|hrs?|h)`));
    const much = half || long ? null : take(rx(`${NUM} (${UNITS})(?: of)?`));
    if (half) [type, target] = ["duration", 30];
    else if (long) [type, target] = ["duration", Math.max(1, Math.round(num(long[1]) * (/^h/i.test(long[2]) ? 60 : 1)))];
    else if (much) {
      const n = num(much[1]);
      const word = much[2].toLowerCase();
      if (n > 1 || !/^(glass|cup|bottle|page|chapter|portion|serving|piece|lap|time)/.test(word)) [type, target, unit] = ["count", n, word];
      // "Ten push-ups": the thing itself is the name.
      if (!/[a-z]/i.test(rest.replace(/\b(do|my|the|of|for)\b/gi, ""))) rest = ` ${word} `;
    }
  }

  // The rest is its name.
  let name = rest.replace(/[\s,.;]+/g, " ").trim();
  if (giveUp) {
    type = "avoid";
    name = name.replace(/^(?:please )?(no|not?|stop|quit|give up|giving up|avoid|don'?t|cut out|without)\s+/i, "");
    name = `No ${name.charAt(0).toLowerCase()}${name.slice(1)}`;
    if (/\bbed\b/i.test(name)) part = "evening";
  } else {
    name = name.replace(/^(?:i (?:want|would like|'d like) to|start|please)\s+/i, "").replace(/\s+(?:for|of|at|on|in|and|every|each|the|a)$/i, "").replace(/^(?:for|of)\s+/i, "");
    name = name.charAt(0).toUpperCase() + name.slice(1);
  }
  name = name.slice(0, 80);
  if (!name) name = text.trim().slice(0, 80);
  return { name, type, target, unit, schedule, time_of_day: part, reminders, intention, icon: guessPicture(`${name} ${unit}`), follows: type === "avoid" ? null : follows(`${name} ${unit}`) };
}

function follows(s: string): RuleName | null {
  const t = s.toLowerCase();
  if (/\b(gym|work ?outs?|lift(ing)?|weights|training)\b/.test(t)) return "workout";
  if (/\b(journal(ling|ing)?|diary)\b/.test(t)) return "entry";
  if (/\bprotein\b/.test(t)) return "protein";
  if (/\bwater\b/.test(t) && !/\b(plants?|garden|flowers?|lawn)\b/.test(t)) return "water";
  if (/\bsteps\b/.test(t)) return "steps";
  if (/\bsleep\b/.test(t)) return "sleep";
  if (/\bweigh(ing)?([- ]?in)?\b/.test(t)) return "weigh_in";
  if (/\b(lesson|study|studying|learn|learning|spanish|french|german|italian|japanese|korean|chinese|mandarin|portuguese|maths?|revision)\b/.test(t)) return "lesson";
  return null;
}

/** The fields a new habit takes from what was said. */
export function fieldsOf(s: Said): Partial<Habit> {
  const { follows: _follows, ...rest } = s;
  return rest;
}
