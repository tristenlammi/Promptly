import type { Book } from "./book";
import { dueOn, duplicateGroups, fmtDate, lastContacted, shortName, strongKeys, upcomingDates, displayName } from "./model";
import { isHouseOnly } from "./house";
import type { Contact } from "./types";
import { daysBetween } from "@/items/ui";

/*
 * The few lines on top of the list: a birthday this week, someone it has
 * been a while with, somebody who is in here twice. At most two about
 * people, and only about those you chose: favourites, people you asked to be
 * nudged about, and your Family and Friends.
 */

export interface SoonLine {
  c: Contact;
  title: string;
  small: string;
}

const WEEKDAY = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "long" });

/** "today", "tomorrow", "on Friday", "on 14 January". */
export function onDay(day: string, today: string): string {
  const n = daysBetween(today, day);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  return n > 1 && n < 7 ? `on ${WEEKDAY(day)}` : `on ${fmtDate(day, { year: day.slice(0, 4) !== today.slice(0, 4) && n > 180 })}`;
}

/** "9 days", "7 weeks", "4 months", "2 years": how long ago, in one round number. */
export function howLong(days: number): string {
  const say = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (days < 14) return say(Math.max(1, days), "day");
  if (days < 70) return say(Math.round(days / 7), "week");
  if (days < 730) return say(Math.max(2, Math.round(days / 30.4)), "month");
  return say(Math.round(days / 365), "year");
}

const everyWords: Record<number, string> = { 7: "every week", 14: "every 2 weeks", 30: "every month", 60: "every 2 months", 90: "every few months", 180: "twice a year", 365: "once a year" };
export const everyLabel = (days: number) => everyWords[days] ?? `every ${days} days`;

export function soonLines({ data, facts }: Pick<Book, "data" | "facts">, today: string, max = 2): SoonLine[] {
  const close = new Set(data.groups.filter((g) => /^(family|friends)$/i.test(g.name)).map((g) => g.id));
  const chosen = data.contacts.filter((c) => c.favorite || c.cadence_days || c.groups.some((g) => close.has(g)));
  const out: SoonLine[] = upcomingDates({ ...data, contacts: chosen }, 6, today)
    .filter((d) => d.kind === "birthday")
    .map((d) => ({
      c: d.contact,
      title: `${shortName(d.contact)}’s birthday, ${d.inDays === 0 ? "today" : d.inDays === 1 ? "tomorrow" : WEEKDAY(d.date)}`,
      small: d.turns ? `Turning ${d.turns}` : fmtDate(d.date, { year: false }),
    }));
  const seen = new Set(out.map((l) => l.c.id));
  const late = chosen
    .filter((c) => c.cadence_days && !seen.has(c.id))
    .map((c) => ({ c, due: dueOn(c, today, facts.last[c.id]?.day), last: lastContacted(c, facts.last[c.id]?.day) }))
    .filter((x) => x.due && x.due <= today)
    .sort((a, b) => (a.due as string).localeCompare(b.due as string));
  for (const { c, last } of late) {
    const plan = facts.soon[c.id];
    out.push({
      c,
      title: last ? `It’s been ${howLong(daysBetween(last, today))} since ${shortName(c)}` : `Say hello to ${shortName(c)}`,
      small: plan ? `You’re both at ${plan.title} ${onDay(plan.day, today)}` : `You wanted a nudge ${everyLabel(c.cadence_days as number)}`,
    });
  }
  return out.slice(0, max);
}

export interface Twice {
  keep: Contact;
  others: Contact[];
  why: string;
  /** Once in your own book and once in House: joining only links the two. */
  house: boolean;
}

/** How much is known about someone: joining keeps the fullest. */
export function completeness(c: Contact): number {
  let n = 0;
  for (const v of [c.first, c.last, c.company, c.title, c.nickname, c.birthday, c.notes, c.met_how, c.photo, c.relation]) if (v) n++;
  return n + c.phones.length + c.emails.length + c.addresses.length + c.interactions.length * 2 + c.relationships.length + c.remember.length + (c.favorite ? 5 : 0);
}

/** The first pair that is surely one person: the same email, whole phone
 *  number or card. Never because of a name. */
export function twice({ data, item }: Pick<Book, "data" | "item">, country: string): Twice | null {
  const byId = new Map(data.contacts.map((c) => [c.id, c]));
  for (const g of duplicateGroups(item.data, country, { strongOnly: true })) {
    const all = g.ids.map((id) => byId.get(id)).filter((c): c is Contact => !!c).sort((a, b) => completeness(b) - completeness(a));
    if (all.length > 1) return { keep: all[0], others: all.slice(1), why: sentence(g.reasons), house: false };
  }
  const ruled = new Set(data.settings.not_duplicates);
  const keys = new Map<string, Contact>();
  for (const h of data.contacts) if (isHouseOnly(h.id)) for (const k of strongKeys(h, country)) keys.set(k, h);
  if (keys.size)
    for (const c of item.data.contacts) {
      if (c.house_id) continue;
      const hit = [...strongKeys(c, country)].find((k) => keys.has(k));
      const h = hit && keys.get(hit);
      if (h && !ruled.has([c.id, h.id].sort().join("|"))) return { keep: byId.get(c.id) ?? c, others: [h], why: "Once here and once in House", house: true };
    }
  return null;
}

const WHY: Record<string, string> = { "same email": "Same email", "same phone": "Same phone number", "same card": "The same card" };
const sentence = (reasons: string[]) => reasons.map((r) => WHY[r] ?? r).join(", ").replace(/, (\w)/g, (_m, a: string) => `, ${a.toLowerCase()}`) || "The same details";

export const twiceTitle = (t: Twice) => `${displayName(t.keep)} is here ${t.others.length === 1 ? "twice" : `${t.others.length + 1} times`}`;
