/**
 * Your timers and alarms in the browser. Everything here is changed on this
 * device first and sent after (``sync``), so a timer starts at once and with
 * no connection; the server's answer is everything as it now is. How two
 * devices agree is written down in ``backend/app/clock/service.py``: no
 * device says what time it is, only how long is left and how long ago a
 * change was made.
 *
 * A timer started here rings in this browser (``Ringer.tsx``) while Promptly
 * is open in it, and on the person's phones. An alarm always rings on a phone.
 */
import { create } from "zustand";

import { apiClient } from "@/api/client";
import { uuid } from "@/notes/types";
import { useAuthStore } from "@/store/authStore";

import { dayOf, type Day } from "./words";

export interface Timer {
  id: string;
  label: string;
  total: number;
  /** When it ends, by this browser's clock. */
  ends: number;
  /** Paused with this much left. */
  left: number | null;
  /** Where it was started: a phone's id, "web", or "" (somebody else's). */
  device: string;
  deviceName: string;
  owner: string;
  group: string;
  groupName: string;
  rev: number;
  changed: number;
  sent: boolean;
  /** Started in this browser: it rings here. */
  here?: boolean;
  /** What started it ("recipe:…"), known only to this browser. */
  from?: string;
  /** A rest between sets: a buzz and one short sound, and it's over by itself. */
  soft?: boolean;
}

export interface Alarm {
  id: string;
  label: string;
  hour: number;
  minute: number;
  days: Day[];
  on: boolean;
  /** The one day a repeating alarm is quiet (2026-12-30). */
  skip: string | null;
  sound: string;
  routine: string;
  routineName: string;
  device: string;
  deviceName: string;
  rev: number;
  changed: number;
  sent: boolean;
}

export interface City {
  zone: string;
  name: string;
  /** Whose time it is, if you like. */
  who: string;
}

export interface Named {
  id: string;
  name: string;
}

export interface Phone extends Named {
  /** Its Promptly knows soft timers, and buzzes for them. */
  soft?: boolean;
}

interface Gone {
  id: string;
  alarm: boolean;
  changed: number;
  rev: number;
}

export interface ClockState {
  timers: Timer[];
  alarms: Alarm[];
  gone: Gone[];
  /** Other people's timers put out of sight here. */
  hidden: string[];
  cities: City[];
  citiesRev: number;
  citiesChanged: number;
  citiesSent: boolean;
  /** Timers you've named before. */
  recent: { name: string; ms: number }[];
  watch: { ran: number; since: number | null; laps: number[] };
  groups: Named[];
  phones: Phone[];
  /** The server has answered since the page was opened. */
  heard: boolean;
  /** Why the last try didn't work. */
  trouble: "" | "offline" | "refused";
}

const EMPTY: ClockState = {
  timers: [], alarms: [], gone: [], hidden: [], cities: [], citiesRev: 0, citiesChanged: 0, citiesSent: true, recent: [],
  watch: { ran: 0, since: null, laps: [] }, groups: [], phones: [], heard: false, trouble: "",
};
/** In ``lib/session.ts``: taken away with the person who signs out. */
export const KEY = "promptly.clock";
export const MINUTE = 60_000;
/** Done for longer than this, a timer is over: nobody waits for it. */
const DONE_FOR = 15 * MINUTE;
/** A soft one makes one sound and is over. */
export const SOFT_FOR = 5000;

function saved(text: string | null): Partial<ClockState> {
  try {
    return JSON.parse(text ?? "{}") as Partial<ClockState>;
  } catch {
    return {};
  }
}
const kept = ({ heard: _h, trouble: _t, ...s }: ClockState) => JSON.stringify(s);

export const useClock = create<ClockState>(() => {
  try {
    return { ...EMPTY, ...saved(localStorage.getItem(KEY)) };
  } catch {
    return EMPTY;
  }
});
useClock.subscribe((s) => {
  try {
    localStorage.setItem(KEY, kept(s));
  } catch {
    /* storage blocked: kept while the page is open */
  }
});
// Another tab of this browser changed something. (Writing the same again
// tells nobody, so two tabs never answer each other.)
if (typeof window !== "undefined")
  window.addEventListener?.("storage", (e) => {
    if (e.key === KEY && e.newValue && e.newValue !== kept(useClock.getState())) useClock.setState(saved(e.newValue));
  });

const get = useClock.getState;

/* -------------------------------------------------------- about a timer */

export const leftOf = (t: Timer, now: number) => t.left ?? Math.max(0, t.ends - now);
export const isOver = (t: Timer, now: number) => t.left === null && t.ends <= now;
/** Nobody is waiting for it any more. */
const isGone = (t: Timer, now: number) => t.left === null && t.ends <= now - (t.soft ? SOFT_FOR : DONE_FOR);
export const isMine = (t: Timer) => !t.owner;

/* -------------------------------------------------------- about an alarm */

const dateKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const keyDate = (k: string) => new Date(`${k}T12:00:00`);

/** When it rings next, or null while it's off. An hour that a change of the
 *  clocks skips rings an hour later, as on the phone. */
export function nextRing(a: Pick<Alarm, "hour" | "minute" | "days" | "on" | "skip">, now: number): number | null {
  if (!a.on) return null;
  const t = new Date(now);
  for (let i = 0; i <= 14; i++) {
    const day = new Date(t.getFullYear(), t.getMonth(), t.getDate() + i);
    if (dateKey(day) === a.skip || (a.days.length && !a.days.includes(dayOf(day)))) continue;
    const at = new Date(t.getFullYear(), t.getMonth(), t.getDate() + i, a.hour, a.minute).getTime();
    if (at > now) return at;
  }
  return null;
}

/** The day it would ring next if none were skipped. */
export function nextDay(a: Alarm, now: number): string | null {
  const at = nextRing({ ...a, on: true, skip: null }, now);
  return at === null ? null : dateKey(new Date(at));
}

export function nextAlarm(alarms: Alarm[], now: number): { alarm: Alarm; at: number } | null {
  let best: { alarm: Alarm; at: number } | null = null;
  for (const alarm of alarms) {
    const at = nextRing(alarm, now);
    if (at !== null && (!best || at < best.at)) best = { alarm, at };
  }
  return best;
}

/* -------------------------------------------------------------- changes */

function change(how: (s: ClockState) => Partial<ClockState>) {
  useClock.setState(how(get()));
  void sync();
}

const oneTimer = (id: string, how: (t: Timer, now: number) => Timer) =>
  change((s) => {
    const now = Date.now();
    return { timers: s.timers.map((t) => (t.id === id && isMine(t) ? { ...how(t, now), changed: now, sent: false } : t)) };
  });

const clean = (label: string) => label.replace(/\s+/g, " ").trim().slice(0, 60);

export function startTimer(ms: number, label = "", more: { from?: string; soft?: boolean } = {}): Timer {
  const now = Date.now();
  const t: Timer = {
    id: uuid(), label: clean(label), total: ms, ends: now + ms, left: null, device: "web", deviceName: "", owner: "", group: "", groupName: "", rev: 0, changed: now, sent: false, here: true, ...more,
  };
  change((s) => ({
    timers: [...s.timers, t],
    // What a recipe started isn't one of your usual ones.
    recent: t.label && !more.from ? [{ name: t.label, ms }, ...s.recent.filter((r) => r.name.toLowerCase() !== t.label.toLowerCase())].slice(0, 4) : s.recent,
  }));
  return t;
}

export const pause = (id: string) => oneTimer(id, (t, now) => (t.left !== null || isOver(t, now) ? t : { ...t, left: leftOf(t, now) }));
export const resume = (id: string) => oneTimer(id, (t, now) => (t.left === null ? t : { ...t, ends: now + t.left, left: null }));
export const addTime = (id: string, ms: number) =>
  oneTimer(id, (t, now) => {
    const left = Math.max(1000, leftOf(t, now) + ms);
    // (Set for 7 and one more is a timer of 8, whenever you add it.)
    return { ...t, total: Math.max(isOver(t, now) ? 0 : t.total + ms, t.total, left), ends: now + left, left: t.left === null ? null : left };
  });
export const renameTimer = (id: string, label: string) => oneTimer(id, (t) => ({ ...t, label: clean(label) }));
export const shareTimer = (id: string, group: Named | null) => oneTimer(id, (t) => ({ ...t, group: group?.id ?? "", groupName: group?.name ?? "" }));

export const stopTimer = (id: string) =>
  change((s) => {
    const t = s.timers.find((x) => x.id === id);
    if (!t || !isMine(t)) return { timers: s.timers, hidden: t ? [...s.hidden, id] : s.hidden };
    return { timers: s.timers.filter((x) => x.id !== id), gone: [...s.gone, { id, alarm: false, changed: Date.now(), rev: t.rev }] };
  });

/** The same time and days again turns that one on, not a second beside it. */
export function putAlarm(a: Partial<Alarm> & Pick<Alarm, "hour" | "minute" | "device">): string {
  const now = Date.now();
  const days = [...(a.days ?? [])].sort();
  const same = get().alarms.find((x) => x.hour === a.hour && x.minute === a.minute && x.device === a.device && x.days.join() === days.join() && (!a.label || x.label.toLowerCase() === a.label.toLowerCase()));
  if (same) {
    changeAlarm(same.id, { on: true, skip: a.skip ?? null });
    return same.id;
  }
  const made: Alarm = { label: "", on: true, skip: null, sound: "", routine: "", routineName: "", deviceName: "", rev: 0, ...a, id: uuid(), days, changed: now, sent: false };
  change((s) => ({ alarms: [...s.alarms, made].sort((x, y) => x.hour - y.hour || x.minute - y.minute) }));
  return made.id;
}

export const changeAlarm = (id: string, to: Partial<Alarm>) =>
  change((s) => ({ alarms: s.alarms.map((a) => (a.id === id ? { ...a, ...to, changed: Date.now(), sent: false } : a)) }));
export const turnAlarm = (id: string, on: boolean) => changeAlarm(id, { on, skip: null });
export const removeAlarm = (id: string) =>
  change((s) => {
    const a = s.alarms.find((x) => x.id === id);
    return a ? { alarms: s.alarms.filter((x) => x.id !== id), gone: [...s.gone, { id, alarm: true, changed: Date.now(), rev: a.rev }] } : {};
  });

export const setCities = (how: (c: City[]) => City[]) =>
  change((s) => {
    const seen = new Set<string>();
    const cities = how(s.cities).filter((c) => !seen.has(c.zone + c.name) && seen.add(c.zone + c.name)).slice(0, 12);
    return { cities, citiesChanged: Date.now(), citiesSent: false };
  });

/** The stopwatch stays in this browser. */
export function startStop() {
  const { watch: w } = get();
  const now = Date.now();
  useClock.setState({ watch: w.since === null ? { ...w, since: now } : { ...w, ran: w.ran + now - w.since, since: null } });
}
export function lapOrReset() {
  const { watch: w } = get();
  useClock.setState({ watch: w.since === null ? EMPTY.watch : { ...w, laps: [watchShown(w, Date.now()), ...w.laps].slice(0, 999) } });
}
export const watchShown = (w: ClockState["watch"], now: number) => w.ran + (w.since === null ? 0 : Math.max(0, now - w.since));

/* -------------------------------------------------------- with the server */

export interface Answer {
  timers: { id: string; label: string; total_ms: number; paused: boolean; left_ms: number; ago_ms: number; rev: number; device: string; device_name: string; group: string; group_name: string; owner: string; soft?: boolean }[];
  alarms: { id: string; label: string; hour: number; minute: number; days: Day[]; on: boolean; skip: string | null; sound: string; ago_ms: number; rev: number; routine: string; routine_name: string; device: string; device_name: string }[];
  gone: string[];
  cities: { places: City[]; ago_ms: number; rev: number } | null;
  groups: Named[];
  devices: Phone[];
}

export const unsent = (s: ClockState) => s.gone.length > 0 || !s.citiesSent || s.timers.some((t) => !t.sent) || s.alarms.some((a) => !a.sent);

/** What the server hasn't heard yet, or null. */
export function outgoing(s: ClockState, now: number): object | null {
  if (!unsent(s)) return null;
  const ago = (changed: number) => Math.max(0, now - changed);
  const gone = (alarm: boolean) => s.gone.filter((g) => g.alarm === alarm).map((g) => ({ id: g.id, ago_ms: ago(g.changed), rev: g.rev }));
  return {
    device: "web",
    soft: true,
    timers: s.timers.filter((t) => !t.sent && isMine(t)).map((t) => ({ id: t.id, label: t.label, total_ms: t.total, left_ms: t.left ?? t.ends - now, paused: t.left !== null, device: t.device || "web", group: t.group || null, ago_ms: ago(t.changed), rev: t.rev, soft: !!t.soft })),
    alarms: s.alarms.filter((a) => !a.sent).map((a) => ({ id: a.id, label: a.label, hour: a.hour, minute: a.minute, days: a.days, on: a.on, skip: a.skip, sound: a.sound, routine: a.routine || null, device: a.device, ago_ms: ago(a.changed), rev: a.rev })),
    gone_timers: gone(false),
    gone_alarms: gone(true),
    ...(s.citiesSent ? {} : { cities: { ago_ms: ago(s.citiesChanged), rev: s.citiesRev, places: s.cities } }),
  };
}

/** The server's answer to what was sent from ``before``, over what is here
 *  now. What was changed here while it was on its way stays, as a change to
 *  the version the server has now. */
export function merged(s: ClockState, before: ClockState, got: Answer, now: number): Partial<ClockState> {
  const was = new Map<string, Timer | Alarm>([...before.timers, ...before.alarms].map((x) => [x.id, x]));
  const touched = (x: Timer | Alarm) => !x.sent && was.get(x.id) !== x;
  const sentGone = new Set(before.gone.map((g) => g.id));
  const revs = new Map([...got.timers, ...got.alarms].map((x) => [x.id, x.rev]));
  const gone = s.gone.filter((g) => !sentGone.has(g.id)).map((g) => ({ ...g, rev: revs.get(g.id) ?? g.rev }));
  const out = new Set([...gone.map((g) => g.id)]);
  const dead = new Set(got.gone);

  const timers: Timer[] = got.timers.filter((t) => !out.has(t.id)).map((t) => {
    const have = s.timers.find((x) => x.id === t.id);
    if (have && touched(have)) return { ...have, rev: t.rev };
    let ends = now + t.left_ms;
    // The same version as we have: how long an answer takes shouldn't make it jump.
    if (have && have.left === null && Math.abs(have.ends - ends) < 2000) ends = have.ends;
    return {
      id: t.id, label: t.label, total: t.total_ms, ends, left: t.paused ? t.left_ms : null, device: t.device, deviceName: t.device_name, owner: t.owner, group: t.group, groupName: t.group_name,
      rev: t.rev, changed: now - t.ago_ms, sent: true, ...(have?.here ? { here: true } : {}), ...(have?.from ? { from: have.from } : {}), ...(t.soft ? { soft: true } : {}),
    };
  });
  const alarms: Alarm[] = got.alarms.filter((a) => !out.has(a.id)).map((a) => {
    const have = s.alarms.find((x) => x.id === a.id);
    if (have && touched(have)) return { ...have, rev: a.rev };
    return { id: a.id, label: a.label, hour: a.hour, minute: a.minute, days: a.days, on: a.on, skip: a.skip, sound: a.sound, routine: a.routine, routineName: a.routine_name, device: a.device, deviceName: a.device_name, rev: a.rev, changed: now - a.ago_ms, sent: true };
  });
  // Made here while the answer was on its way.
  const inAnswer = (id: string) => revs.has(id) || dead.has(id);
  timers.push(...s.timers.filter((t) => !inAnswer(t.id) && touched(t)));
  alarms.push(...s.alarms.filter((a) => !inAnswer(a.id) && touched(a)));
  const cities = s.citiesSent || s.cities === before.cities
    ? { cities: got.cities?.places ?? [], citiesRev: got.cities?.rev ?? 0, citiesSent: true }
    : { citiesRev: got.cities?.rev ?? 0 };
  return {
    // In the order they were started, whichever device did it.
    timers: timers.sort((a, b) => a.ends - (a.left ?? a.total) - (b.ends - (b.left ?? b.total))),
    alarms: alarms.sort((a, b) => a.hour - b.hour || a.minute - b.minute),
    gone,
    hidden: s.hidden.filter((id) => got.timers.some((t) => t.id === id)),
    ...cities,
    groups: got.groups,
    phones: got.devices,
    heard: true,
    trouble: "",
  };
}

let flying = false;
let again = false;
let tries = 0;
let retry: ReturnType<typeof setTimeout> | undefined;

/** Send what changed, take in what others did. Tries again by itself while
 *  something here is unsent. */
export async function sync(): Promise<void> {
  if (!useAuthStore.getState().user) return;
  if (flying) {
    again = true;
    return;
  }
  flying = true;
  clearTimeout(retry);
  try {
    do {
      again = false;
      const before = get();
      const left = Date.now();
      const body = outgoing(before, left);
      const { data } = await (body ? apiClient.post<Answer>("/clock/sync", body) : apiClient.get<Answer>("/clock", { params: { soft: 1 } }));
      const now = Date.now();
      // Half of the way there and back is how old the answer is.
      useClock.setState(merged(get(), before, data, now - Math.round(Math.min(now - left, 4000) / 2)));
      tries = 0;
    } while (again || unsent(get()));
  } catch (e) {
    const status = (e as { response?: { status?: number } }).response?.status ?? 0;
    // Said no to what we sent: asking again won't change that. Take what the server has.
    const refused = status === 400 || status === 422;
    if (refused) {
      useClock.setState((s) => ({ timers: s.timers.map((t) => ({ ...t, sent: true })), alarms: s.alarms.map((a) => ({ ...a, sent: true })), gone: [], citiesSent: true, trouble: "refused" }));
    } else useClock.setState({ trouble: "offline" });
    if (refused || unsent(get())) retry = setTimeout(() => void sync(), refused ? 0 : Math.min(60_000, 2000 * 2 ** tries++));
  } finally {
    flying = false;
  }
}

/** What ran out long ago goes, also with no connection. */
export function tidy(now = Date.now()) {
  const s = get();
  const timers = s.timers.filter((t) => !isGone(t, now));
  if (timers.length !== s.timers.length) useClock.setState({ timers });
}
