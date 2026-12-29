import type { FoldedLine, InboxPage, ThreadRow } from "./api";

export const idOf = (row: { account_id: string; key: string }) => `${row.account_id}/${row.key}`;

/** One page of a list, however it was asked for: the inbox comes in parts. */
export interface ListPage {
  threads: ThreadRow[];
  next: string | null;
  waiting?: ThreadRow[];
  fresh?: ThreadRow[];
  folded?: FoldedLine[];
}

export const inboxPage = (p: InboxPage): ListPage => ({ threads: p.earlier, next: p.next, waiting: p.waiting, fresh: p.new, folded: p.folded });

export interface Sections {
  waiting: ThreadRow[];
  fresh: ThreadRow[];
  folded: FoldedLine[];
  earlier: ThreadRow[];
}

/** The inbox as it stands. What was new when you came stays under New after you've
 *  read it (``seenNew``), so nothing jumps away under your eyes or your thumb: it
 *  moves down the next time you come. */
export function inboxSections(pages: ListPage[], seenNew: ReadonlySet<string>, gone: ReadonlySet<string>): Sections {
  const first = pages[0];
  const waiting = (first?.waiting ?? []).filter((r) => !gone.has(idOf(r)));
  const taken = new Set(waiting.map(idOf));
  const once = (rows: ThreadRow[]) => rows.filter((r) => {
    const id = idOf(r);
    if (taken.has(id) || gone.has(id)) return false;
    taken.add(id);
    return true;
  });
  const fresh = once(first?.fresh ?? []);
  const rest = once(pages.flatMap((p) => p.threads));
  const kept = rest.filter((r) => seenNew.has(idOf(r)));
  return {
    waiting,
    fresh: kept.length ? [...fresh, ...kept].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)) : fresh,
    folded: first?.folded ?? [],
    earlier: kept.length ? rest.filter((r) => !seenNew.has(idOf(r))) : rest,
  };
}

/** After Done on the email you're reading: the next one still asking for something
 *  (waiting, or new), else simply the next one down. ``null``: nothing left. */
export function nextAfter(order: ThreadRow[], asking: ReadonlySet<string>, leaving: ReadonlySet<string>, openId: string): ThreadRow | null {
  const at = order.findIndex((r) => idOf(r) === openId);
  const below = order.slice(at + 1).filter((r) => !leaving.has(idOf(r)));
  const above = order.slice(0, Math.max(0, at)).filter((r) => !leaving.has(idOf(r))).reverse();
  const wants = (r: ThreadRow) => asking.has(idOf(r));
  return below.find(wants) ?? above.find(wants) ?? below[0] ?? above[0] ?? null;
}
