import { useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { mailApi, type Conversation, type ThreadAction, type ThreadRef, type ThreadRow } from "./api";
import { whenWords } from "./later";
import { idOf, type ListPage } from "./sections";

const UNDO_MS = 5000;
const LEAVE_MS = 260;
/** As many as the server takes at once. */
export const MAX_PICKED = 500;

export type Away = "archive" | "trash" | "spam";
type Placed = ThreadRef & { labels?: string[] };
type Pages = InfiniteData<ListPage>;

// Small enough to show the moment you ask, and take back if the mailbox says no.
const SHOWN_AT_ONCE: ReadonlySet<ThreadAction> = new Set<ThreadAction>(["star", "unstar", "read", "unread", "no_reply", "not_owed"]);

function flagged(row: ThreadRow, action: ThreadAction): ThreadRow {
  if (action === "star") return { ...row, starred: true };
  if (action === "unstar") return { ...row, starred: false };
  if (action === "read") return { ...row, unread: 0 };
  if (action === "unread") return { ...row, unread: Math.max(1, row.unread) };
  if (action === "no_reply") return { ...row, needs_reply: false, waiting: false };
  if (action === "not_owed") return { ...row, owed: false };
  return row;
}

const awayWords = (action: Away, n: number): string => {
  if (action === "archive") return n > 1 ? `${n} put away` : "Done";
  if (action === "trash") return n > 1 ? `${n} deleted` : "Deleted";
  return n > 1 ? `${n} marked as spam` : "Marked as spam";
};

/** The lists again, as they are now. One still on its way for the first time was asked for
 *  before the change: without stopping it, that answer would stand (Trash without what you
 *  just deleted). */
async function freshList(qc: QueryClient) {
  await qc.cancelQueries({ queryKey: ["mail-threads"] });
  await qc.invalidateQueries({ queryKey: ["mail-threads"] });
}

const emails = (n: number) => `${n} email${n === 1 ? "" : "s"}`;

/**
 * Putting emails away and getting them back. A row leaves the list at once; it only
 * really happens once the undo has passed, or when the page closes.
 *
 * place    what's on screen: going somewhere else means you've finished with Undo
 * onLeave  these are leaving the list now
 */
export function useMoves(place: string, onLeave: (rows: ThreadRef[]) => void) {
  const qc = useQueryClient();
  // Closing up before it's gone, so the list settles rather than jumps.
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Map<string, number>());
  const told = useRef(onLeave);
  told.current = onLeave;

  const refresh = useCallback(() => {
    void freshList(qc);
    for (const key of ["mail-overview", "mail-conversation"]) void qc.invalidateQueries({ queryKey: [key] });
  }, [qc]);

  const leave = useCallback((ids: string[]) => {
    setLeaving((v) => new Set([...v, ...ids]));
    for (const id of ids) {
      timers.current.set(id, window.setTimeout(() => {
        timers.current.delete(id);
        setGone((v) => new Set(v).add(id));
      }, LEAVE_MS));
    }
  }, []);

  const stay = useCallback((ids: string[]) => {
    for (const id of ids) {
      // The server can answer before the row has finished closing.
      window.clearTimeout(timers.current.get(id));
      timers.current.delete(id);
    }
    const without = (v: ReadonlySet<string>) => (ids.some((id) => v.has(id)) ? new Set([...v].filter((id) => !ids.includes(id))) : v);
    setGone(without);
    setLeaving(without);
  }, []);

  /** A star or a read mark shows straight away. Call what this gives back to undo that. */
  const showNow = useCallback((many: ThreadRef[], action: ThreadAction) => {
    const ids = new Set(many.map(idOf));
    const before = [...qc.getQueriesData({ queryKey: ["mail-threads"] }), ...qc.getQueriesData({ queryKey: ["mail-conversation"] })];
    // An answer already on its way would put the old mark back.
    void qc.cancelQueries({ queryKey: ["mail-threads"] });
    void qc.cancelQueries({ queryKey: ["mail-conversation"] });
    const each = (rows: ThreadRow[]) => rows.map((t) => (ids.has(idOf(t)) ? flagged(t, action) : t));
    qc.setQueriesData<Pages>({ queryKey: ["mail-threads"] }, (old) => (old && {
      ...old,
      pages: old.pages.map((p) => ({ ...p, threads: each(p.threads), ...(p.waiting && { waiting: each(p.waiting) }), ...(p.fresh && { fresh: each(p.fresh) }) })),
    }));
    // Not "unread": the open conversation would only mark itself read again.
    if (action === "star" || action === "unstar" || action === "read") {
      for (const at of many) {
        qc.setQueryData<Conversation>(["mail-conversation", at.account_id, at.key], (old) => (old && {
          ...old,
          messages: old.messages.map((m, i) => (action === "read" ? { ...m, seen: true } : action === "unstar" ? { ...m, starred: false } : i === old.messages.length - 1 ? { ...m, starred: true } : m)),
        }));
      }
    }
    return () => {
      for (const [key, data] of before) qc.setQueryData(key, data);
    };
  }, [qc]);

  const act = useCallback(async (what: ThreadRef | ThreadRef[], action: ThreadAction) => {
    const many = Array.isArray(what) ? what : [what];
    const takeBack = SHOWN_AT_ONCE.has(action) ? showNow(many, action) : null;
    try {
      await mailApi.actMany(many, action);
      refresh();
    } catch (e) {
      takeBack?.();
      toast.error(apiErrorMessage(e, "Couldn't do that."));
    }
  }, [refresh, showNow]);

  // ---- Done, Delete, Spam: inside their undo time still

  const away = useRef<{ action: Away; rows: ThreadRef[]; last: ThreadRef[]; timer: number; shown: string } | null>(null);

  /** Send what's been put away so far, now. */
  const flush = useCallback((closing = false) => {
    const b = away.current;
    if (!b) return;
    away.current = null;
    window.clearTimeout(b.timer);
    toast.dismiss(b.shown);
    if (closing) {
      mailApi.actManyAsPageCloses(b.rows, b.action);
      return;
    }
    void (async () => {
      try {
        await mailApi.actMany(b.rows, b.action);
        // Kept off the list until the new list is here, or it flashes back.
        await freshList(qc);
        void qc.invalidateQueries({ queryKey: ["mail-overview"] });
        void qc.invalidateQueries({ queryKey: ["mail-conversation"] });
      } catch (e) {
        toast.error(apiErrorMessage(e, "Couldn't do that."));
      } finally {
        stay(b.rows.map(idOf));
      }
    })();
  }, [qc, stay]);

  /** Several in a row (swiping down the list) share one notice that counts them; its
   *  Undo puts back the last one. */
  const moveAway = useCallback((what: ThreadRef | ThreadRef[], action: Away) => {
    const many = (Array.isArray(what) ? what : [what]).map(({ account_id, key }) => ({ account_id, key }));
    if (many.length === 0) return;
    told.current(many);
    leave(many.map(idOf));
    // The other kind of move, or a very long run: the earlier ones go now.
    if (away.current && (away.current.action !== action || away.current.rows.length + many.length > MAX_PICKED)) flush();
    const before = away.current;
    if (before) window.clearTimeout(before.timer);
    const rows = before ? [...before.rows, ...many] : many;
    const timer = window.setTimeout(() => flush(), UNDO_MS);
    let shown = before?.shown ?? "";
    if (shown) toast.update(shown, { message: awayWords(action, rows.length) });
    else {
      shown = toast.success(awayWords(action, rows.length), {
        // Ours to take down: it stays for as long as Undo still works.
        duration: 0,
        action: {
          label: "Undo",
          onClick: () => {
            // Undo is for the last one you moved; the ones before it go now.
            const b = away.current;
            if (!b) return;
            stay(b.last.map(idOf));
            b.rows = b.rows.filter((r) => !b.last.includes(r));
            if (b.rows.length) flush();
            else {
              away.current = null;
              window.clearTimeout(b.timer);
            }
          },
        },
      });
    }
    away.current = { action, rows, last: many, timer, shown };
  }, [leave, stay, flush]);

  // Going to look for it means you've finished with Undo, and it has to be there.
  useEffect(() => flush(), [place, flush]);

  // Closing the app or leaving it on a phone mustn't lose what you just did.
  useEffect(() => {
    const closing = () => flush(true);
    const hiddenNow = () => {
      if (document.visibilityState === "hidden") flush(true);
    };
    window.addEventListener("pagehide", closing);
    document.addEventListener("visibilitychange", hiddenNow);
    return () => {
      window.removeEventListener("pagehide", closing);
      document.removeEventListener("visibilitychange", hiddenNow);
      // To another app inside Promptly: the page lives on, so it goes the usual way.
      flush();
    };
  }, [flush]);

  // ---- to a label, back to the Inbox, Later: straight away, and undo puts it back

  const undoable = useRef<{ shown: string } | null>(null);
  /** Do it now, and offer the way back for a while. */
  const now = useCallback(async (many: ThreadRef[], words: string, job: () => Promise<unknown>, back: () => Promise<unknown>, stays = false) => {
    const ids = many.map(idOf);
    if (undoable.current) toast.dismiss(undoable.current.shown);
    undoable.current = null;
    if (!stays) {
      told.current(many);
      leave(ids);
    }
    const settled = async () => {
      await qc.invalidateQueries({ queryKey: ["mail-threads"] });
      void qc.invalidateQueries({ queryKey: ["mail-overview"] });
      void qc.invalidateQueries({ queryKey: ["mail-conversation"] });
    };
    try {
      await job();
      await settled();
    } catch (e) {
      stay(ids);
      toast.error(apiErrorMessage(e, "Couldn't move that."));
      return;
    }
    stay(ids);
    const shown = toast.success(words, {
      action: { label: "Undo", onClick: () => void back().then(settled).catch((e) => toast.error(apiErrorMessage(e, "Couldn't put that back."))) },
    });
    undoable.current = { shown };
  }, [leave, stay, qc]);

  const put = async (which: ThreadRef[], label: string | null, action: ThreadAction) => {
    if (label) await mailApi.labelMany(which, label);
    else await mailApi.actMany(which, action);
  };

  /** Into a label, or back to the Inbox (null). Undo puts each back where it was. */
  const moveTo = useCallback((many: Placed[], label: { id: string; name: string } | null, from: { place: "inbox" | "archive" | "trash" | "spam"; label?: string }) => {
    const where = label?.name ?? "your inbox";
    const words = label ? (many.length > 1 ? `${emails(many.length)} moved to ${where}` : `Moved to ${where}`) : many.length > 1 ? `${emails(many.length)} back in your inbox` : "Back in your inbox";
    return now(many, words, () => put(many, label?.id ?? null, "inbox"), async () => {
      const places = new Map<string | null, ThreadRef[]>();
      for (const row of many) {
        const place = row.labels?.[0] ?? from.label ?? null;
        places.set(place, [...(places.get(place) ?? []), row]);
      }
      for (const [place, which] of places) await put(which, place, from.place);
    });
  }, [now]);

  /** Out of the way until then. Null: back now. Undo gives each the time it had. */
  const later = useCallback((many: (ThreadRef & { later?: string | null })[], until: Date | null, stays = false) => now(
    many,
    until ? (many.length > 1 ? `${emails(many.length)} back ${whenWords(until)}` : `Back ${whenWords(until)}`) : many.length > 1 ? `${emails(many.length)} back in your inbox` : "Back in your inbox",
    () => mailApi.later(many, until),
    async () => {
      const times = new Map<string | null, ThreadRef[]>();
      for (const row of many) times.set(row.later ?? null, [...(times.get(row.later ?? null) ?? []), row]);
      for (const [time, which] of times) await mailApi.later(which, time ? new Date(time) : null);
    },
    stays,
  ), [now]);

  return { leaving, gone, moveAway, moveTo, later, act, showNow, refresh, now };
}

export type Moves = ReturnType<typeof useMoves>;
