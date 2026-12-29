/*
 * Small JSON diffs between two states of an item file (RFC 6902 subset:
 * add / replace / remove). A save sends the patch from the last confirmed
 * state instead of the whole file; the server answers with the *fix* (what
 * its validation changed). Mirrors ``backend/app/items/jsonpatch.py``.
 */

export type PatchOp =
  | { op: "add"; path: string; value: unknown }
  | { op: "replace"; path: string; value: unknown }
  | { op: "remove"; path: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const esc = (k: string) => k.replace(/~/g, "~0").replace(/\//g, "~1");
const unesc = (k: string) => k.replace(/~1/g, "/").replace(/~0/g, "~");

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (isObj(a)) {
    if (!isObj(b)) return false;
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    for (const k of ka) if (!(k in b) || !deepEqual(a[k], b[k])) return false;
    return true;
  }
  return false;
}

/** Ops that turn ``a`` into ``b``. */
export function diff(a: unknown, b: unknown, path = "", ops: PatchOp[] = []): PatchOp[] {
  if (deepEqual(a, b)) return ops;
  if (isObj(a) && isObj(b)) {
    for (const k of Object.keys(a)) if (!(k in b)) ops.push({ op: "remove", path: `${path}/${esc(k)}` });
    for (const [k, v] of Object.entries(b)) {
      if (!(k in a)) ops.push({ op: "add", path: `${path}/${esc(k)}`, value: v });
      else diff(a[k], v, `${path}/${esc(k)}`, ops);
    }
    return ops;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    // Keep the common start and end; only the middle changed (an entry
    // removed from a 100k-review log is one op, not the whole list).
    const n = a.length;
    const m = b.length;
    let p = 0;
    while (p < n && p < m && deepEqual(a[p], b[p])) p++;
    let s = 0;
    while (s < n - p && s < m - p && deepEqual(a[n - 1 - s], b[m - 1 - s])) s++;
    const am = a.slice(p, n - s);
    const bm = b.slice(p, m - s);
    const common = Math.min(am.length, bm.length);
    for (let i = 0; i < common; i++) diff(am[i], bm[i], `${path}/${p + i}`, ops);
    if (am.length > bm.length) {
      for (let i = common; i < am.length; i++) ops.push({ op: "remove", path: `${path}/${p + common}` });
    } else {
      for (let i = common; i < bm.length; i++) {
        ops.push({ op: "add", path: `${path}/${s === 0 ? "-" : p + i}`, value: bm[i] });
      }
    }
    return ops;
  }
  ops.push({ op: "replace", path, value: b });
  return ops;
}

/** ``ops`` applied to a copy of ``doc``; parts they don't touch stay the same
 *  objects. Throws on a path that doesn't fit. */
export function applyPatch<T>(doc: T, ops: PatchOp[]): T {
  if (!ops.length) return doc;
  const whole = ops.find((op) => op.path === "");
  const { draft, done } = whole ? { draft: copy(doc), done: null } : draftOf(doc);
  let root: unknown = draft;
  for (const op of ops) {
    if (op.path === "") {
      if (op.op === "remove") throw new Error("can't remove the root");
      root = op.value;
      continue;
    }
    const toks = tokens(op.path);
    let parent: any = root;
    for (const t of toks.slice(0, -1)) {
      parent = Array.isArray(parent) ? parent[Number(t)] : parent?.[t];
      if (parent === undefined) throw new Error(`no ${op.path}`);
    }
    const last = toks[toks.length - 1];
    if (Array.isArray(parent)) {
      const i = last === "-" ? parent.length : Number(last);
      if (op.op === "add") parent.splice(i, 0, op.value);
      else if (op.op === "replace") parent[i] = op.value;
      else parent.splice(i, 1);
    } else {
      if (op.op === "remove") delete parent[last];
      else parent[last] = op.value;
    }
  }
  return done ? done() : (root as T);
}

const copy = <T>(v: T): T => (typeof structuredClone === "function" ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
const tokens = (path: string) => path.slice(1).split("/").map(unesc);

/* --------------------------------------------------- changes to keep ---- */

/*
 * A change kept for later (undo, or closed with no connection) meets a file
 * that may have moved on: the third workout is now the fourth. So its places
 * are written with the ids of the things in them, never a number in a list:
 *
 *   /workouts/@w9/notes                 the workout w9, wherever it is
 *   /active@w9/exercises/@e2/sets/@t5   what was open then, also when another
 *                                       device has put it in a list since
 *   add /workouts/@w9                   in front of w9 ("-": at the end)
 *
 * A list whose things have no id (a habit's ticks) keeps what went and what came
 * instead, each with how many the same there were afterwards: that tells a
 * change that had already arrived from one that hadn't.
 *
 * Only for this device: what is sent to the server is a ``diff``.
 */
export type KeptOp =
  | PatchOp
  | { op: "order"; path: string; value: string[] }
  | { op: "lines"; path: string; at: number; out: [line: unknown, left: number][]; value: [line: unknown, count: number][] };

const idOf = (v: unknown): string | null => (isObj(v) && typeof v.id === "string" ? v.id : null);

/** The ids of a list in which everything has its own; else null. */
function idsOf(list: unknown[]): string[] | null {
  const ids = list.map(idOf);
  return ids.every((x) => x !== null) && new Set(ids).size === ids.length ? (ids as string[]) : null;
}

const count = (list: unknown[], x: unknown) => list.reduce((n: number, y) => n + (deepEqual(x, y) ? 1 : 0), 0);

function lines(a: unknown[], b: unknown[], path: string): KeptOp {
  let at = 0;
  while (at < a.length && at < b.length && deepEqual(a[at], b[at])) at++;
  let end = 0;
  while (end < a.length - at && end < b.length - at && deepEqual(a[a.length - 1 - end], b[b.length - 1 - end])) end++;
  const said = (list: unknown[]) => list.slice(at, list.length - end).map((x): [unknown, number] => [x, count(b, x)]);
  return { op: "lines", path, at, out: said(a), value: said(b) };
}

function applyLines(list: unknown[], op: Extract<KeptOp, { op: "lines" }>): void {
  // Untouched since: exactly there, in its order.
  if (op.out.length && op.out.every(([x], i) => op.at + i < list.length && deepEqual(list[op.at + i], x))) {
    list.splice(op.at, op.out.length, ...op.value.map(([x]) => x));
    return;
  }
  for (const [x, left] of op.out) {
    if (count(list, x) > left) list.splice(list.findIndex((y) => deepEqual(x, y)), 1);
  }
  op.value.forEach(([x, n], i) => {
    if (count(list, x) < n) list.splice(Math.min(op.at + i, list.length), 0, x);
  });
}

/** What turns ``a`` into ``b``, to keep and apply later with ``applyKept``. */
export function changes(a: unknown, b: unknown, path = "", ops: KeptOp[] = []): KeptOp[] {
  if (a === b || deepEqual(a, b)) return ops;
  if (isObj(a) && isObj(b) && idOf(a) === idOf(b)) {
    const place = (k: string) => {
      const id = idOf(a[k]);
      return `${path}/${esc(k)}${id === null ? "" : `@${esc(id)}`}`;
    };
    for (const k of Object.keys(a)) if (!(k in b)) ops.push({ op: "remove", path: place(k) });
    for (const [k, v] of Object.entries(b)) {
      if (!(k in a)) ops.push({ op: "add", path: `${path}/${esc(k)}`, value: v });
      else changes(a[k], v, place(k), ops);
    }
    return ops;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const was = idsOf(a);
    const is = idsOf(b);
    if (!was || !is) {
      ops.push(lines(a, b, path));
      return ops;
    }
    const before = new Map(was.map((id, i) => [id, a[i]]));
    const after = new Set(is);
    for (const id of was) if (!after.has(id)) ops.push({ op: "remove", path: `${path}/@${esc(id)}` });
    b.forEach((v, i) => before.has(is[i]) && changes(before.get(is[i]), v, `${path}/@${esc(is[i])}`, ops));
    for (let i = b.length - 1; i >= 0; i--) {
      if (!before.has(is[i])) ops.push({ op: "add", path: `${path}/${i + 1 < b.length ? `@${esc(is[i + 1])}` : "-"}`, value: b[i] });
    }
    const stayed = was.filter((id) => after.has(id));
    const now = is.filter((id) => before.has(id));
    if (stayed.some((id, i) => id !== now[i])) ops.push({ op: "order", path, value: is });
    return ops;
  }
  ops.push({ op: "replace", path, value: b });
  return ops;
}

/** Where ``t`` ("3", "-" or "@id") is in a list; -1 when it's gone. */
function at(list: unknown[], t: string): number {
  if (t === "-") return list.length;
  return t.startsWith("@") ? list.findIndex((x) => idOf(x) === t.slice(1)) : Number(t);
}

/** "active@w9" → ["active", "w9"], unless that is a key of its own. */
function split(parent: Record<string, unknown>, t: string): [string, string | null] {
  const i = t.lastIndexOf("@");
  return i > 0 && !(t in parent) ? [t.slice(0, i), t.slice(i + 1)] : [t, null];
}

function into(parent: unknown, t: string): unknown {
  if (Array.isArray(parent)) return parent[at(parent, t)];
  if (!isObj(parent)) return undefined;
  const [key, id] = split(parent, t);
  if (id === null || idOf(parent[key]) === id) return parent[key];
  for (const v of Object.values(parent)) {
    const found = Array.isArray(v) ? v.find((x) => idOf(x) === id) : undefined;
    if (found) return found;
  }
  return undefined;
}

function walk(from: unknown, toks: string[]): unknown {
  let v = from;
  for (const t of toks) v = into(v, t);
  return v;
}

/** Kept changes put on ``draft`` itself, as far as what they change is still there. */
export function applyKept(draft: unknown, ops: KeptOp[]): void {
  for (const op of ops) {
    const value: unknown = "value" in op ? copy(op.value) : undefined;
    if (op.path === "" && op.op !== "order" && op.op !== "lines") {
      if (!isObj(draft) || !isObj(value)) continue;
      for (const k of Object.keys(draft)) delete draft[k];
      Object.assign(draft, value);
      continue;
    }
    const toks = tokens(op.path);
    if (op.op === "order" || op.op === "lines") {
      const list = op.path === "" ? draft : walk(draft, toks);
      if (!Array.isArray(list)) continue;
      if (op.op === "order") order(list, op.value);
      else applyLines(list, copy(op));
      continue;
    }
    const parent = walk(draft, toks.slice(0, -1));
    const last = toks[toks.length - 1];
    if (Array.isArray(parent)) {
      const i = at(parent, last);
      if (op.op === "add") {
        // Sent once already, and the answer was lost: it isn't added twice.
        const there = idOf(value) === null ? -1 : parent.findIndex((x) => idOf(x) === idOf(value));
        if (there >= 0) parent[there] = value;
        else parent.splice(i < 0 ? parent.length : i, 0, value);
      } else if (i >= 0 && i < parent.length) parent.splice(i, 1, ...(op.op === "replace" ? [value] : []));
    } else if (isObj(parent)) {
      const [key, id] = split(parent, last);
      // It was about another thing than the one that is there now.
      if (id !== null && parent[key] && idOf(parent[key]) !== id) continue;
      if (op.op === "remove") delete parent[key];
      else parent[key] = value;
    }
  }
}

/** The things in ``ids`` in that order; what else is there stays where it is. */
function order(list: unknown[], ids: string[]): void {
  const said: unknown[] = ids.map((id) => list.find((x) => idOf(x) === id)).filter((x) => x !== undefined);
  const places = list.flatMap((x, i) => (said.includes(x) ? [i] : []));
  places.forEach((i, n) => (list[i] = said[n]));
}

/* -------------------------------------------------------------- drafts --- */

/**
 * A private copy of a file to change. Its parts are copied when they are first
 * touched: ticking one set mustn't copy five years of workouts. ``done`` gives
 * the result, in which every part nobody touched is still the same object.
 */
export function draftOf<T>(base: T): { draft: T; done: () => T } {
  if (!isObj(base)) {
    const draft = copy(base);
    return { draft, done: () => draft };
  }
  const draft: Record<string, unknown> = {};
  const untouched = new Set(Object.keys(base));
  const settle = (k: string, value: unknown) => {
    untouched.delete(k);
    Object.defineProperty(draft, k, { value, writable: true, enumerable: true, configurable: true });
    return value;
  };
  for (const k of Object.keys(base)) {
    const v = base[k];
    if (typeof v !== "object" || v === null) draft[k] = v;
    else Object.defineProperty(draft, k, { get: () => settle(k, copy(v)), set: (x) => settle(k, x), enumerable: true, configurable: true });
  }
  return {
    draft: draft as T,
    done: () => {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(draft)) {
        const lazy = untouched.has(k) && Object.getOwnPropertyDescriptor(draft, k)?.get;
        out[k] = lazy ? base[k] : draft[k];
      }
      return out as T;
    },
  };
}
