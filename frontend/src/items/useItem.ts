import { useQueryClient } from "@tanstack/react-query";
import axios from "axios";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuthStore } from "@/store/authStore";

import { itemsApi, type ItemDoc } from "./api";
import { applyKept, applyPatch, changes, diff, draftOf, type KeptOp } from "./jsonpatch";
import { heldOf, landed, merge, missing, open as opening, type Answer, type Got, type Held, type Older } from "./months";
import { offlineStore } from "./offlineStore";
import { uid } from "./ui/format";

/**
 * The live handle on an item file every item view works through.
 *
 * Changes are **mutators** — ``item.update(d => { d.sets.push(set) })`` —
 * applied at once to what's on screen and saved a moment later as a small
 * patch. Saves carry the revision they were made against; if the file
 * changed somewhere else (another device, the AI panel, a chat) the server
 * answers with the newer state and the pending mutators are replayed on top
 * of it, so nobody's change is lost and nothing is overwritten blindly.
 *
 * Mutators can run more than once, so: make ids, times and random values
 * *outside* them, but compute anything **relative to the current state**
 * (``+1``, toggles, "append") *inside* them from the draft — then a replay on
 * someone else's newer state adds to it instead of overwriting it.
 *
 * Offline: unsaved changes are kept on the device (an outbox patch in
 * IndexedDB, written at once) and survive the app being closed; the last confirmed state is
 * cached so the item opens with no connection. Saving resumes when the
 * connection comes back.
 *
 * A page's changes go one after the other: a save waits for an action that is
 * running and the other way round, and a save that got no answer is sent again
 * under its own name, so it's never done twice.
 */

export type SaveStatus = "saved" | "saving" | "offline" | "error" | "readonly";

export interface ItemHandle<T> {
  fileId: string;
  data: T;
  revision: number;
  canEdit: boolean;
  status: SaveStatus;
  /** False while the server can't be reached (working from the device copy). */
  connected: boolean;
  /** Change the data (``draft`` is a private copy — mutate it freely).
   *  May run more than once: ids / times / randomness outside it,
   *  state-relative changes (increments, toggles) inside it. */
  update: (mutator: (draft: T) => void) => void;
  /** Run one of the kind's server actions as the person (saves first). */
  runAction: <R = unknown>(name: string, args?: Record<string, unknown>) => Promise<{ summary: string; result: R }>;
  /** Send what's waiting now, rather than in a moment: when the page shows
   *  something the server works out from it. */
  saveNow: () => void;
  /** Undo this session's last own edit — only what it changed, so edits
   *  from other devices or the assistant made since are kept. */
  undo: () => void;
  canUndo: boolean;
  /** Take a newer server state (the AI panel calls this when it's done). */
  accept: (answer: Answer<T>) => void;
  /** Ask the server for something else that changes this file and answers with
   *  it: what is waiting is saved first, and the new state is taken. */
  send: <R extends Answer<T>>(ask: () => Promise<R>) => Promise<R>;
  /** A long diary (``data.days``) comes with its last months. Whether this
   *  day's month is here; ``open`` fetches months ("2024-03"), or all. */
  has: (day: string) => boolean;
  open: (months?: string[]) => Promise<void>;
  /** The months that are kept apart, here or not: what is counted over all of
   *  the diary, the server counts for these. */
  apart: Older;
  /** Re-read from the server now. */
  refresh: () => Promise<void>;
}

const SAVE_DELAY_MS = 450;
const POLL_MS = 8000;
const UNDO_DEPTH = 30;
const OUTBOX_DELAY_MS = 250;
const CACHE_DELAY_MS = 1500;

/** ``data`` with these changes, as far as they still fit it. */
function applied<T>(data: T, mutators: ((d: T) => void)[]): T {
  if (!mutators.length) return data;
  const { draft, done } = draftOf(data);
  for (const m of mutators) {
    try {
      m(draft);
    } catch (e) {
      console.warn("item change no longer applies", e);
    }
  }
  return done();
}

export function useItem<T>(doc: ItemDoc<T>): ItemHandle<T> {
  const fileId = doc.file_id;
  const canEdit = doc.access === "edit";
  const userId = useAuthStore((s) => s.user?.id) ?? "anon";
  // What the server has confirmed, and the changes made on top of it.
  const start = useRef<Held<T>>(undefined as unknown as Held<T>);
  start.current ??= heldOf(doc);
  const confirmed = useRef<Held<T>>(start.current);
  const pending = useRef<((d: T) => void)[]>([]);
  const inFlight = useRef(false);
  const acting = useRef(0);
  // A save on its way, until the server says what became of it.
  const sent = useRef<{ id: string; batch: ((d: T) => void)[] } | null>(null);
  const nextId = useRef("");
  nextId.current ||= uid("s_");
  /** The save that is on its way, or the one that goes next. */
  const saving = useCallback(() => sent.current ?? { id: nextId.current, batch: isolate.current ? pending.current.slice(0, 1) : pending.current.slice() }, []);
  // A newer state that came while a save was on its way.
  const later = useRef<Answer<T> | null>(null);
  const timer = useRef<number | null>(null);
  const retry = useRef(0);
  // After a refused save: send one change at a time, so only the bad one is lost.
  const isolate = useRef(false);
  const history = useRef<KeptOp[][]>([]);
  const outboxTimer = useRef<number | null>(null);
  const cacheTimer = useRef<number | null>(null);
  const [view, setViewState] = useState<Held<T>>(start.current);
  const viewRef = useRef(view);
  const setView = useCallback((v: Held<T>) => {
    viewRef.current = v;
    setViewState(v);
  }, []);
  const [status, setStatusState] = useState<SaveStatus>(canEdit ? "saved" : "readonly");
  const statusRef = useRef(status);
  const setStatus = useCallback((s: SaveStatus) => {
    statusRef.current = s;
    setStatusState(s);
  }, []);
  const alive = useRef(true);
  // Today and the reminder card in the corner are built from these files (tasks, health,
  // and so on): once a change is saved, they look again rather than wait for their timer.
  const qc = useQueryClient();
  const tellToday = useCallback(() => void qc.invalidateQueries({ queryKey: ["today"] }), [qc]);
  const [connected, setConnected] = useState(!doc.offline);

  // ---- the device copy: outbox (unsaved changes) + last confirmed state
  // What an earlier visit left there is read first, or it would be written over.
  const boxRead = useRef(!canEdit);
  const boxWritten = useRef(0);
  const persistOutbox = useCallback(
    (now = false) => {
      if (!canEdit) return;
      const write = () => {
        if (!boxRead.current) return;
        boxWritten.current = Date.now();
        if (!pending.current.length) {
          void offlineStore.clearOutbox(userId, fileId);
          return;
        }
        const { id, batch } = saving();
        const all = batch.length === pending.current.length;
        const mid = all ? viewRef.current.data : applied(confirmed.current.data, batch);
        const ops = changes(confirmed.current.data, mid);
        const more = all ? [] : changes(mid, viewRef.current.data);
        if (ops.length || more.length) {
          void offlineStore.putOutbox(userId, fileId, {
            base_revision: confirmed.current.revision,
            ops,
            save_id: id,
            ...(more.length ? { more } : {}),
            at: new Date().toISOString(),
          });
        }
      };
      if (outboxTimer.current) window.clearTimeout(outboxTimer.current);
      // The first change at once: the phone may close the app the next moment.
      if (now || Date.now() - boxWritten.current > OUTBOX_DELAY_MS) write();
      else outboxTimer.current = window.setTimeout(write, OUTBOX_DELAY_MS);
    },
    [canEdit, fileId, saving, userId],
  );

  const cacheConfirmed = useCallback(() => {
    if (cacheTimer.current) window.clearTimeout(cacheTimer.current);
    cacheTimer.current = window.setTimeout(() => {
      void offlineStore.putDoc(userId, { ...doc, data: confirmed.current.data, revision: confirmed.current.revision, older: { ...confirmed.current.closed, ...confirmed.current.opened }, opened: confirmed.current.opened });
    }, CACHE_DELAY_MS);
  }, [doc, userId]);

  const recompute = useCallback(() => {
    setView({ ...confirmed.current, data: applied(confirmed.current.data, pending.current) });
  }, [setView]);

  /** Make ``a`` the confirmed state, if it's newer (``own``: whatever it is).
   *  Months that are here and have changed are fetched first. */
  const adopt = useCallback(
    (a: Answer<T>, own = false): Promise<void> | undefined => {
      if (inFlight.current && !own) {
        if (a.revision > (later.current?.revision ?? 0)) later.current = a;
        return undefined;
      }
      const go = (got: Got): Promise<void> | undefined => {
        if (!own && a.revision <= confirmed.current.revision) return undefined;
        const next = merge(confirmed.current, a, got);
        if (!Array.isArray(next)) {
          confirmed.current = next;
          recompute();
          cacheConfirmed();
          return undefined;
        }
        return itemsApi.older(fileId, next).then(async (x) => {
          const same = next.every((m) => x.months[m]?.id === a.older![m][0]);
          if (inFlight.current && !own) return adopt(a);
          return same ? go({ ...got, ...x.months }) : adopt(await itemsApi.get<T>(fileId), own);
        });
      };
      return go({});
    },
    [cacheConfirmed, fileId, recompute],
  );

  const open = useCallback(
    async (months?: string[]) => {
      const want = () => Object.keys(confirmed.current.closed).filter((m) => !months || months.includes(m));
      for (let n = 0; want().length; n++) {
        if (n > 2) throw new Error("That day couldn't be opened.");
        // Not the ones that were here a moment ago: they changed since.
        if (n) await adopt(await itemsApi.get<T>(fileId));
        const got = await itemsApi.older(fileId, months ? want() : []);
        const next = opening(confirmed.current, got.months);
        if (next === confirmed.current) continue;
        confirmed.current = next;
        recompute();
        cacheConfirmed();
      }
    },
    [adopt, cacheConfirmed, fileId, recompute],
  );

  /** ``leaving``: the page goes, so not even an action is waited for. */
  const flush = useCallback(async (leaving = false): Promise<void> => {
    if (inFlight.current || !pending.current.length || !canEdit || (acting.current && !leaving)) return;
    inFlight.current = true;
    setStatus("saving");
    if (!sent.current) {
      sent.current = saving();
      nextId.current = uid("s_");
    }
    const { id, batch } = sent.current;
    const made = () => {
      const base = confirmed.current;
      const next = applied(base.data, batch);
      const ops = diff(base.data, next);
      return { base, next, ops, small: ops.length <= 2000 && JSON.stringify(ops).length <= 256_000 };
    };
    const drop = () => (pending.current = pending.current.filter((m) => !batch.includes(m)));
    const whole = async (next: T, revision: number) => {
      const res = await itemsApi.save<T>(fileId, next, revision, id);
      confirmed.current = heldOf(res);
    };
    try {
      // Send only what changed (a few fields, not a multi-MB file); the
      // whole file only when the change is most of it anyway.
      let { base, next, ops, small } = made();
      if (!small && Object.keys(base.closed).length) {
        await open();
        ({ base, next, ops, small } = made());
      }
      if (!ops.length) {
        // Nothing actually changed — no save needed.
      } else if (small) {
        try {
          const res = await itemsApi.savePatch<T>(fileId, ops, base.revision, id);
          if (res.had) {
            drop();
            await adopt(res, true);
          } else confirmed.current = landed(base, confirmed.current, res.fix.length ? applyPatch(next, res.fix) : next, res.revision, res.older);
        } catch (e) {
          // A server that doesn't take patches (an older version mid-update)
          // answers 422 — send the whole file instead of losing the change.
          if (!(axios.isAxiosError(e) && e.response?.status === 422) || Object.keys(base.closed).length) throw e;
          await whole(next, base.revision);
        }
      } else await whole(next, base.revision);
      sent.current = null;
      drop();
      if (!pending.current.length) isolate.current = false;
      retry.current = 0;
      setConnected(true);
      cacheConfirmed();
      if (ops.length && !pending.current.length) tellToday();
      if (alive.current) setStatus(pending.current.length ? "saving" : "saved");
    } catch (err) {
      let e: unknown = err;
      // An answer of any kind, so it isn't on its way any more.
      if (axios.isAxiosError(e) && e.response && e.response.status < 500 && e.response.status !== 408) sent.current = null;
      let taken = false;
      if (axios.isAxiosError(e) && e.response?.status === 409 && e.response.data?.data) {
        // Changed elsewhere: take theirs, replay ours on top, save again.
        try {
          await adopt(e.response.data as Answer<T>, true);
          taken = true;
        } catch (gone) {
          e = gone; // a month of it couldn't be fetched: again in a moment
        }
      }
      if (taken) {
        retry.current = 0;
      } else if (axios.isAxiosError(e) && e.response && e.response.status < 500 && e.response.status !== 408) {
        if (batch.length > 1) {
          // Find the change the server refuses; keep the rest.
          isolate.current = true;
          retry.current = 0;
        } else {
          drop();
          if (!pending.current.length) isolate.current = false;
          if (alive.current) setStatus("error");
          const detail = e.response.data?.detail;
          const { toast } = await import("@/store/toastStore");
          toast.error(typeof detail === "string" ? `Not saved: ${detail}` : "That change couldn't be saved.");
        }
      } else {
        retry.current += 1;
        if (alive.current) {
          setStatus("offline");
          setConnected(false);
        }
      }
    } finally {
      inFlight.current = false;
      if (alive.current) recompute();
      // Saved everything: clear the device copy at once (a delay could let a
      // closed app replay a change that already landed).
      persistOutbox(!pending.current.length);
      const newer = later.current;
      later.current = null;
      if (newer) void adopt(newer)?.catch(() => undefined);
    }
    if (pending.current.length && alive.current) {
      const wait = retry.current ? Math.min(30_000, 1000 * 2 ** retry.current) : 0;
      timer.current = window.setTimeout(() => void flush(), wait);
    }
  }, [adopt, cacheConfirmed, canEdit, fileId, open, persistOutbox, recompute, saving, setStatus, tellToday]);

  const schedule = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
  }, [flush]);

  const update = useCallback(
    (mutator: (draft: T) => void) => {
      if (!canEdit) return;
      const before = viewRef.current.data;
      pending.current.push(mutator);
      recompute();
      // Undo = the inverse of just this change (not a snapshot of the file).
      const inverse = changes(viewRef.current.data, before);
      const away = missing(confirmed.current, inverse);
      if (away.length) {
        // A day that isn't here: fetched first, or the change would be made to an empty one.
        pending.current = pending.current.filter((m) => m !== mutator);
        recompute();
        void open(away).then(
          () => again.current(mutator),
          async () => {
            const { toast } = await import("@/store/toastStore");
            toast.error("No connection, so that day can't be opened now.");
          },
        );
        return;
      }
      if (inverse.length) history.current = [...history.current.slice(-(UNDO_DEPTH - 1)), inverse];
      setStatus("saving");
      persistOutbox();
      schedule();
    },
    [canEdit, open, persistOutbox, recompute, schedule, setStatus],
  );
  const again = useRef(update);
  again.current = update;

  const saveNow = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    void flush();
  }, [flush]);

  const undo = useCallback(() => {
    const ops = history.current.pop();
    if (!ops) return;
    pending.current.push((d) => applyKept(d, ops));
    recompute();
    persistOutbox();
    schedule();
  }, [persistOutbox, recompute, schedule]);

  const refresh = useCallback(async () => {
    try {
      const fresh = await itemsApi.get<T>(fileId);
      await adopt(fresh);
    } catch {
      /* offline: keep what's on screen */
    }
  }, [adopt, fileId]);

  const accept = useCallback(
    (a: Answer<T>) => {
      // Without a month of it, the next look at the server brings it.
      void adopt(a)?.catch(() => undefined);
    },
    [adopt],
  );

  const send = useCallback(
    async <R extends Answer<T>>(ask: () => Promise<R>) => {
      // Our own pending edits land first, so the action sees them.
      if (timer.current) window.clearTimeout(timer.current);
      while (pending.current.length || inFlight.current || acting.current) {
        if (!inFlight.current && !acting.current) await flush();
        else await new Promise((r) => setTimeout(r, 60));
        if (statusRef.current === "offline") break;
      }
      acting.current += 1;
      try {
        const res = await ask();
        await adopt(res)?.catch(() => undefined);
        tellToday();
        return res;
      } finally {
        acting.current -= 1;
        if (pending.current.length) schedule();
      }
    },
    [adopt, flush, schedule, tellToday],
  );

  const runAction = useCallback(
    async <R,>(name: string, args: Record<string, unknown> = {}) => {
      const res = await send(() => itemsApi.action<T>(fileId, name, args));
      return { summary: res.summary, result: res.result as R };
    },
    [fileId, send],
  );

  // Unsaved changes from an earlier visit (the app was closed offline):
  // replay them on top of what's here now, and save.
  useEffect(() => {
    if (!canEdit) return;
    let live = true;
    void offlineStore.getOutbox(userId, fileId).then((box) => {
      const ops = [...(box?.ops ?? []), ...(box?.more ?? [])];
      const replay = () => {
        boxRead.current = true;
        const left = [box?.ops, box?.more].filter((x) => x?.length).map((x) => (d: T) => applyKept(d, x as KeptOp[]));
        pending.current.unshift(...left);
        // It may have landed just as the app was closed: the server knows it by its name.
        if (box?.save_id && box.ops.length && !sent.current) sent.current = { id: box.save_id, batch: left.slice(0, 1) };
        if (!live) return;
        if (ops.length) {
          recompute();
          schedule();
        }
        if (pending.current.length) persistOutbox(true);
      };
      // About a day in a month that isn't here: that first. Until then it
      // stays where it is, on the device.
      const get = (): void => {
        const away = live && ops.length ? missing(confirmed.current, ops) : [];
        if (away.length) void open(away).then(replay, () => window.setTimeout(get, POLL_MS));
        else replay();
      };
      get();
    });
    cacheConfirmed();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId, userId]);

  // Newer revisions from elsewhere: poll while visible and idle, and on focus;
  // the connection coming back sends what's waiting.
  useEffect(() => {
    alive.current = true;
    const check = async () => {
      if (document.hidden || pending.current.length || inFlight.current) return;
      try {
        const rev = await itemsApi.revision(fileId);
        if (alive.current) setConnected(true);
        if (rev > confirmed.current.revision) await refresh();
        if (statusRef.current === "offline" && alive.current) setStatus(canEdit ? "saved" : "readonly");
      } catch {
        if (alive.current) setConnected(false);
      }
    };
    const t = window.setInterval(check, POLL_MS);
    const onFocus = () => void check();
    const onOnline = () => {
      retry.current = 0;
      if (pending.current.length) void flush();
      else void check();
    };
    const onHide = () => {
      if (document.hidden) persistOutbox(true);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onFocus);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onHide);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (pending.current.length) {
        persistOutbox(true);
        void flush(true);
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      alive.current = false;
      window.clearInterval(t);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onFocus);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("beforeunload", beforeUnload);
      // Leaving the page: keep what's pending on the device, and send it.
      if (pending.current.length) {
        persistOutbox(true);
        void flush(true);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId]);

  return useMemo(
    () => ({
      fileId,
      data: view.data,
      revision: view.revision,
      canEdit,
      status,
      connected,
      update,
      saveNow,
      runAction,
      undo,
      canUndo: history.current.length > 0,
      accept,
      refresh,
      send,
      has: (day: string) => !(day.slice(0, 7) in view.closed),
      open,
      apart: { ...view.closed, ...view.opened },
    }),
    [fileId, view, canEdit, status, connected, update, saveNow, runAction, undo, accept, refresh, send, open],
  );
}
