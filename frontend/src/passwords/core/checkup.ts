// The check-up: every login once, under its worst reason, worst first (D195). All of it is worked
// out on the device. For leaks the first five characters of a password's hash go out, through the
// server. What was found stays here, sealed; it never syncs.
import { breachCount, supports2fa, type TwoFaDirectory } from "./health";
import { baseDomain, hostOf } from "./match";
import type { Item } from "./model";
import { strengthOf } from "./strength";

export type Reason = "leaked" | "easy" | "reused" | "old";
export type Finding = {
  item: Item;
  reason: Reason;
  /** Leaked: how often it was seen. */
  times?: number;
  /** Reused: how many other logins have the same one. */
  others?: number;
};

/** What's known about one login's password: `m` says which password that was. */
type Known = { m: string; s: number; l?: number };
export type CheckNote = { v: 1; at: string | null; known: Record<string, Known> };
export const EMPTY_CHECK: CheckNote = { v: 1, at: null, known: {} };

const OLD_MS = 365 * 86_400_000;
const DAY = 86_400_000;

const watched = (i: Item) => i.body.kind === "login" && !!i.body.password && !i.deleted && !i.body.archived;
const changedAt = (i: Item): string => i.body.passwordChangedAt ?? i.body.createdAt;
/** Which password a note is about, without saying anything about the password itself. */
const mark = (i: Item): string => `${changedAt(i)}/${i.body.password!.length}`;

export function checkIsDue(note: CheckNote, now = Date.now()): boolean {
  return !note.at || now - new Date(note.at).getTime() >= DAY;
}

/** Look at whatever isn't known yet, and once a day ask again about leaks. `range` left out:
 *  the server's leak check is off or can't be reached. `onProgress` can throw to stop it, and
 *  `keep` is handed what's known so far now and then, so that stopping doesn't mean starting over. */
export async function checkUp(
  items: Item[],
  note: CheckNote,
  opts: { range?: (prefix: string) => Promise<string>; now?: number; full?: boolean; onProgress?: (done: number, total: number) => void; keep?: (sofar: CheckNote) => void } = {},
): Promise<CheckNote> {
  const now = opts.now ?? Date.now();
  const logins = items.filter(watched);
  const again = !!opts.full || checkIsDue(note, now);
  const known: Record<string, Known> = {};
  const leaks = new Map<string, number>();
  let done = 0;
  let asked = false;
  let failed = false;
  let rested = performance.now();
  for (const i of logins) {
    const pw = i.body.password!;
    const m = mark(i);
    const before = note.known[i.id]?.m === m ? note.known[i.id] : undefined;
    const s = before?.s ?? (await strengthOf(pw, [i.body.username ?? "", i.body.title])).score;
    // Thousands of logins mustn't hold up somebody typing: never longer than half a frame at a time.
    if (!before && performance.now() - rested > 8) {
      await new Promise((r) => setTimeout(r));
      rested = performance.now();
    }
    let l = before?.l;
    if (opts.range && !failed && (again || l === undefined)) {
      try {
        l = leaks.get(pw) ?? (await breachCount(pw, opts.range));
        leaks.set(pw, l);
        asked = true;
      } catch {
        // Not reachable: what was known stays, and it's due again next time.
        failed = true;
      }
    }
    known[i.id] = l === undefined ? { m, s } : { m, s, l };
    opts.onProgress?.(++done, logins.length);
    if (done % 250 === 0) opts.keep?.({ v: 1, at: note.at, known: { ...note.known, ...known } });
  }
  const complete = again && !failed && (asked || !opts.range || !logins.length);
  return { v: 1, at: complete ? new Date(now).toISOString() : note.at, known };
}

const ORDER: Reason[] = ["leaked", "easy", "reused", "old"];

/** What to change, worst first. Which are used twice, and which are old, is always as it is now. */
export function toChange(items: Item[], note: CheckNote, now = Date.now()): Finding[] {
  const logins = items.filter(watched);
  const same = new Map<string, number>();
  for (const i of logins) same.set(i.body.password!, (same.get(i.body.password!) ?? 0) + 1);
  const out: Finding[] = [];
  for (const item of logins) {
    const k = note.known[item.id];
    const here = k && k.m === mark(item) ? k : undefined;
    const others = same.get(item.body.password!)! - 1;
    if (here?.l) out.push({ item, reason: "leaked", times: here.l });
    else if (here && here.s <= 1) out.push({ item, reason: "easy" });
    else if (others > 0) out.push({ item, reason: "reused", others });
    else if (now - new Date(changedAt(item)).getTime() > OLD_MS) out.push({ item, reason: "old" });
  }
  return out.sort(
    (a, b) =>
      ORDER.indexOf(a.reason) - ORDER.indexOf(b.reason) ||
      (b.times ?? 0) - (a.times ?? 0) ||
      (b.others ?? 0) - (a.others ?? 0) ||
      changedAt(a.item).localeCompare(changedAt(b.item)),
  );
}

export function reasonText(f: Pick<Finding, "reason" | "others" | "item">, now = Date.now()): string {
  switch (f.reason) {
    case "leaked":
      return "Seen in a leak, so strangers may have it";
    case "easy":
      return "Easy to guess";
    case "reused":
      return f.others === 1 ? "The same password as one other" : `The same password as ${f.others} others`;
    case "old": {
      const years = Math.floor((now - new Date(changedAt(f.item)).getTime()) / OLD_MS);
      return years <= 1 ? "Older than a year" : `${years} years old`;
    }
  }
}

/** Counts only, for the Today page of whoever turned that on. */
export function countsOf(list: Finding[]): { weak: number; reused: number; breached: number; old: number } {
  const n = (r: Reason) => list.filter((f) => f.reason === r).length;
  return { weak: n("easy"), reused: n("reused"), breached: n("leaked"), old: n("old") };
}

export type Better = { codes: { item: Item; doc?: string }[]; passkeys: Item[]; http: Item[] };

/** Nice to have, and never a fault: where a one-time code or a passkey would work too, and saved
 *  addresses without a lock on the line. */
export function couldBeBetter(items: Item[], dir: { twofa?: TwoFaDirectory; passkeys?: Record<string, unknown> }): Better {
  const out: Better = { codes: [], passkeys: [], http: [] };
  for (const item of items.filter(watched)) {
    const b = item.body;
    if ((b.urls ?? []).some((u) => u.url.startsWith("http://") && !/^http:\/\/(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1|[^/.:]+(?:[/:]|$)|[^/:]+\.(?:local|lan|home|internal)(?:[/:]|$))/i.test(u.url))) out.http.push(item);
    const host = hostOf(b.urls?.[0]?.url ?? "");
    if (!host) continue;
    if (!b.passkeys?.length && dir.passkeys?.[baseDomain(host) ?? host]) out.passkeys.push(item);
    else if (!b.totp && dir.twofa) {
      const hit = supports2fa(host, dir.twofa);
      if (hit) out.codes.push({ item, doc: hit.doc });
    }
  }
  return out;
}
