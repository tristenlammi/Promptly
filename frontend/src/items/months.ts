import type { KeptOp } from "./jsonpatch";

/*
 * A long diary, month by month. The server sends the last months of it and
 * says which older ones there are (``older``: month → [id, days in it]); a
 * month's days are fetched when somebody looks at it. An id stands for what is
 * in the month: the same id is the same days. Mirrors backend/app/items/parts.py.
 *
 * Two rules keep it safe: a month that is here stays here (so what is waiting
 * to be saved always finds its day), and nothing is changed in one that isn't.
 */

export type Older = Record<string, [id: string, days: number]>;
export type Got = Record<string, { id: string; days: Record<string, unknown> }>;

/** A state of the file, as an answer brings it. */
export interface Answer<T> {
  data: T;
  revision: number;
  older?: Older;
  /** Only of the copy on this device: the older months that are in ``data``. */
  opened?: Older;
}

export interface Held<T> {
  data: T;
  revision: number;
  /** Older months that aren't in ``data``. */
  closed: Older;
  /** Older months that are. */
  opened: Older;
}

type Days = Record<string, unknown>;
const daysOf = (data: unknown): Days => (data as { days?: Days })?.days ?? {};
const withDays = <T>(data: T, days: Days): T => ({ ...data, days }) as T;
const pick = (days: Days, months: Older): Days => Object.fromEntries(Object.entries(days).filter(([d]) => d.slice(0, 7) in months));

/** The file as it was just loaded. */
export function heldOf<T>(a: Answer<T>): Held<T> {
  const opened = a.opened ?? {};
  return { data: a.data, revision: a.revision, opened, closed: Object.fromEntries(Object.entries(a.older ?? {}).filter(([m]) => !(m in opened))) };
}

/** A newer state, with the months that were here; or the months to fetch
 *  first, because they have changed. */
export function merge<T>(was: Held<T>, a: Answer<T>, got: Got = {}): Held<T> | string[] {
  if (!a.older || !Object.keys(a.older).length) return { data: a.data, revision: a.revision, closed: {}, opened: {} };
  const mine = daysOf(was.data);
  const here = new Set(Object.keys(mine).map((d) => d.slice(0, 7)));
  const closed: Older = {};
  const opened: Older = {};
  const need: string[] = [];
  let days: Days = {};
  for (const [m, x] of Object.entries(a.older)) {
    if (m in was.closed || (!(m in was.opened) && !here.has(m))) closed[m] = x;
    else {
      opened[m] = x;
      if (was.opened[m]?.[0] === x[0]) days = { ...days, ...pick(mine, { [m]: x }) };
      else if (got[m]?.id === x[0]) days = { ...days, ...got[m].days };
      else need.push(m);
    }
  }
  if (need.length) return need;
  return { data: Object.keys(days).length ? withDays(a.data, { ...days, ...daysOf(a.data) }) : a.data, revision: a.revision, closed, opened };
}

/** After a save: what was sent is the state. ``now`` may have more months in
 *  it than the state the save was made from (``base``). */
export function landed<T>(base: Held<T>, now: Held<T>, data: T, revision: number, older: Older | undefined): Held<T> {
  const since = Object.fromEntries(Object.entries(now.opened).filter(([m]) => m in base.closed));
  const all = Object.entries(older ?? {});
  return {
    data: Object.keys(since).length ? withDays(data, { ...pick(daysOf(now.data), since), ...daysOf(data) }) : data,
    revision,
    closed: Object.fromEntries(all.filter(([m]) => m in now.closed)),
    opened: Object.fromEntries(all.filter(([m]) => !(m in now.closed))),
  };
}

/** With these months in it, as far as they are the ones the file is made of. */
export function open<T>(h: Held<T>, got: Got): Held<T> {
  const add = Object.fromEntries(Object.entries(h.closed).filter(([m, [id]]) => got[m]?.id === id));
  if (!Object.keys(add).length) return h;
  const days: Days = Object.assign({}, ...Object.keys(add).map((m) => got[m].days));
  return {
    ...h,
    data: withDays(h.data, { ...days, ...daysOf(h.data) }),
    opened: { ...h.opened, ...add },
    closed: Object.fromEntries(Object.entries(h.closed).filter(([m]) => !(m in add))),
  };
}

/** The months a change is about that aren't here. */
export function missing(h: Held<unknown>, ops: KeptOp[]): string[] {
  const all = Object.keys(h.closed);
  if (!all.length) return [];
  const out = new Set<string>();
  for (const op of ops) {
    if (op.path === "" || op.path === "/days") return all;
    if (op.path.startsWith("/days/") && op.path.slice(6, 13) in h.closed) out.add(op.path.slice(6, 13));
  }
  return [...out];
}
