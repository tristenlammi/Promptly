/**
 * What's been said, newest at the bottom. One scroll container holding the
 * chat's loaded run of messages (300 at most: paging trims the far end), so
 * it stays light on a cheap phone. The message at the top of the view is what
 * keeps its place when older ones come in or the far end goes.
 */
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";

import { outOf, roomAppsApi } from "@/api/roomApps";
import type { Message, Room } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import { Skeleton } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { discardPending, sendMessage, toggleReaction } from "../actions";
import { AppMark } from "../apps/marks";
import { appOf, isOutside, rightsIn } from "../apps/model";
import { patchRoom, refreshLinks, shortName } from "../cache";
import { nameList } from "../chats";
import { dayLabel, sameDay, timeOf } from "../format";
import { heartAt, watchGestures } from "../gestures";
import { clearRoomNotifications, readingNow, tellRead } from "../live";
import { calm, EASE } from "../motion";
import { FACES, RECEIPT_WORD, receiptMarks, seenWords, type ReceiptMark } from "../receipts";
import { useRoomsStore, type PendingMessage } from "../store";
import { around, laid, lay, newer, older, openTail, toTail } from "../together";
import { Bubble, Dots, Line, PendingBubble } from "./Bubble";
import type { MessageCtx } from "./ctx";
import { UserAvatar } from "./ui";

const EMPTY_PENDING: PendingMessage[] = [];
const NO_TYPING: Record<string, number> = {};
const GROUP_MS = 5 * 60 * 1000;
/** After this long a silence, the time stands above what's said next. */
const GAP_MS = 60 * 60 * 1000;
const EDGE_PX = 400;
/** Your message isn't there yet after this long: say that it's on its way. */
const LATE_MS = 2500;

const stamp = (iso: string) => new Date(iso).getTime();

/** Said by the same person, right after: no name, no face, tight together. */
export function goesWith(prev: Message | undefined, m: Message): boolean {
  if (!prev || m.kind === "system" || prev.kind === "system") return false;
  if (prev.room_id !== m.room_id || prev.kind !== m.kind || prev.author_id !== m.author_id || !sameDay(prev.created_at, m.created_at)) return false;
  return stamp(m.created_at) - stamp(prev.created_at) < GROUP_MS;
}

export function Feed({ room, rooms, title, ctx, linked, lineWords, onSeen }: { room: Room; rooms: Room[]; title: string; ctx: MessageCtx; /** Opened by a link to one message. */ linked: boolean; lineWords: (m: Message) => string; onSeen: (ids: string[]) => void }) {
  const roomId = room.id;
  const qc = useQueryClient();
  // Usually one; somebody's chats of several apps are read together.
  const key = rooms.map((r) => r.id).join();
  const ids = useMemo(() => key.split(","), [key]);
  const windows = useRoomsStore(useShallow((s) => ids.map((id) => s.windows[id])));
  const w = useMemo(() => lay(windows), [windows]);
  const goingOut = useRoomsStore(useShallow((s) => ids.flatMap((id) => s.pending[id] ?? EMPTY_PENDING)));
  const pending = useMemo(() => (ids.length > 1 ? [...goingOut].sort((x, y) => x.created_at.localeCompare(y.created_at)) : goingOut), [goingOut, ids]);
  const writers = useRoomsStore(useShallow((s) => ids.map((id) => s.typing[id] ?? NO_TYPING)));
  const thinking = useRoomsStore((s) => !!s.thinking[roomId]);
  const jump = useRoomsStore((s) => s.jump);
  // Who has seen what, only at the live end: scrolled back it says nothing.
  const marks = useMemo(() => {
    if (!w || w.hasMoreAfter) return null;
    // Of the app you last wrote in, where there are several.
    const mine = ids.length > 1 ? [...w.messages].reverse().find((m) => m.author_id === ctx.meId && m.kind === "user" && !m.deleted)?.room_id : ids[0];
    const got = receiptMarks(ids.length > 1 ? w.messages.filter((m) => m.room_id === mine) : w.messages, rooms.find((r) => r.id === mine)?.receipts, ctx.meId);
    // On its way to another app, or it never got there: it says so itself.
    for (const m of w.messages) if (got[m.id]?.state && (outOf(m)?.state ?? "sent") !== "sent") delete got[m.id];
    return got;
  }, [w, rooms, ids, ctx.meId]);

  const scroller = useRef<HTMLDivElement>(null);
  useFacesMove(scroller, marks);
  const atBottom = useRef(true);
  /** How far down the view was when last seen at the bottom. */
  const lowest = useRef(0);
  const anchor = useRef<{ id: string; offset: number } | null>(null);
  const initialScroll = useRef(true);
  const roomsRef = useRef(rooms);
  roomsRef.current = rooms;
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [farFromBottom, setFarFromBottom] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [error, setError] = useState(false);
  // Where you'd read to when you opened it: the "New" line stays there.
  const [newAfter] = useState<Record<string, number>>(() => Object.fromEntries(rooms.filter((r) => r.unread > 0).map((r) => [r.id, r.last_read_seq])));
  const jumpTried = useRef<number | null>(null);
  const [toOne] = useState(linked);

  // ---- open ----
  // Always at the latest, however much is new; only going to one message opens elsewhere.
  useEffect(() => {
    // (The chat is keyed by room: this mounts fresh for each.)
    const j = useRoomsStore.getState().jump;
    const p: Promise<unknown> =
      toOne || (j && ids.includes(j.roomId))
        ? Promise.resolve() // the jump below loads around its target
        : laid(ids)?.hasMoreAfter
          ? toTail(ids) // you were further back last time
          : openTail(ids);
    p.catch(() => {
      initialScroll.current = false;
      setError(true);
    });
    return () => {
      if (readingNow.rooms === ids) readingNow.rooms = [];
    };
  }, [ids, toOne]);

  const messages = w?.messages;
  const latest = messages?.[messages.length - 1];
  // Where the end is: a number that only grows. Over several rooms that's the time.
  const lastSeq = !latest ? 0 : ids.length > 1 ? stamp(latest.created_at) : latest.seq;
  // The first one you hadn't read; your own is no news.
  const firstNew = useMemo(() => {
    const at = messages?.findIndex((m) => newAfter[m.room_id] !== undefined && m.seq > newAfter[m.room_id]) ?? -1;
    // All of what's here is new, and there is more: the line belongs further up.
    if (at === 0 && w?.hasMoreBefore) return -1;
    return at >= 0 && messages![at].kind === "user" && messages![at].author_id === ctx.meId ? -1 : at;
  }, [messages, w?.hasMoreBefore, newAfter, ctx.meId]);

  // ---- read ----
  const markTimer = useRef<number | null>(null);
  const maybeMarkRead = useCallback(() => {
    const win = laid(ids);
    const visible = document.visibilityState === "visible" && document.hasFocus();
    const reading = visible && atBottom.current && !!win && !win.hasMoreAfter;
    if (reading) readingNow.rooms = ids;
    else if (readingNow.rooms === ids) readingNow.rooms = [];
    if (!reading) return;
    const all = useRoomsStore.getState().windows;
    const read = roomsRef.current
      .map((r) => ({ r, seq: all[r.id]?.messages[all[r.id].messages.length - 1]?.seq ?? 0 }))
      .filter(({ r, seq }) => seq && (seq > r.last_read_seq || r.unread > 0));
    if (!read.length) return;
    if (markTimer.current) window.clearTimeout(markTimer.current);
    markTimer.current = window.setTimeout(() => {
      for (const { r, seq } of read) {
        patchRoom(qc, r.id, (cur) => ({ ...cur, last_read_seq: Math.max(cur.last_read_seq, seq), unread: 0, mentions: 0 }));
        tellRead(r.id, seq);
        clearRoomNotifications(r.id);
      }
    }, 400);
  }, [qc, ids]);

  // Links to pictures run out half a day after they were loaded: a page left
  // open gets fresh ones (now, when you come back, and every ten minutes).
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible") for (const id of ids) void refreshLinks(id).catch(() => undefined);
    };
    check();
    const timer = window.setInterval(check, 10 * 60_000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [ids, w?.version]);

  // Opening a chat clears its notification.
  useEffect(() => ids.forEach(clearRoomNotifications), [ids]);

  useEffect(() => {
    const on = () => maybeMarkRead();
    window.addEventListener("focus", on);
    window.addEventListener("blur", on);
    document.addEventListener("visibilitychange", on);
    return () => {
      window.removeEventListener("focus", on);
      window.removeEventListener("blur", on);
      document.removeEventListener("visibilitychange", on);
      if (markTimer.current) window.clearTimeout(markTimer.current);
    };
  }, [maybeMarkRead]);

  // ---- scrolling ----
  const pin = (el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
    lowest.current = el.scrollTop;
  };
  const scrollToBottom = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    pin(el);
    atBottom.current = true;
    setFarFromBottom(false);
    setUnseen(0);
  }, []);

  const recordAnchor = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    // The rows are in order: halve the search instead of measuring them all.
    const rows = el.querySelectorAll<HTMLElement>("[data-id]");
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].getBoundingClientRect().bottom > top + 4) hi = mid;
      else lo = mid + 1;
    }
    const row = rows[lo];
    anchor.current = row ? { id: row.dataset.id!, offset: row.getBoundingClientRect().top - top } : null;
  }, []);

  // The end of what is here of another app: a hand scrolling up asks that app
  // for one more piece. Nothing else ever does.
  const byHand = useRef(0);
  const hand = () => void (byHand.current = Date.now());
  const [asking, setAsking] = useState(false);
  const askable = rooms.filter((r) => isOutside(r) && !r.no_older);
  // Nothing came, or it went wrong: from then on only the button asks again.
  const inVain = useRef(new Set<string>());
  const furtherBack = async (pressed = false) => {
    const r = askable.find((x) => !inVain.current.has(x.id)) ?? (pressed ? askable[0] : undefined);
    if (!r || asking) return;
    setAsking(true);
    try {
      const got = await roomAppsApi.older(r.id);
      const cur = useRoomsStore.getState().windows[r.id];
      if (got.came && cur) {
        if (cur.messages.length) {
          useRoomsStore.getState().setWindow(r.id, { ...cur, hasMoreBefore: true });
          await older([r.id]);
        } else await toTail([r.id]);
      }
      if (got.no_older) patchRoom(qc, r.id, (x) => ({ ...x, no_older: true }));
      if (!got.came) {
        inVain.current.add(r.id);
        if (pressed) toast.info(got.no_older ? `${ctx.appName(appOf(r))} has nothing older to give.` : "Nothing older came this time. You can try again later.");
      }
    } catch (err) {
      inVain.current.add(r.id);
      toast.error(apiErrorMessage(err, "Older messages couldn't be fetched just now. Try again in a while."));
    } finally {
      setAsking(false);
    }
  };
  const furtherRef = useRef(furtherBack);
  furtherRef.current = furtherBack;

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const win = laid(ids);
    // Something grew (a link's picture, a face) before this event came: nobody
    // scrolled up, so it's still the bottom and the view goes along with it.
    const stays = atBottom.current && el.scrollTop >= lowest.current;
    if (dist < 48) lowest.current = el.scrollTop;
    atBottom.current = (dist < 48 || stays) && !win?.hasMoreAfter;
    setFarFromBottom(!atBottom.current && (dist > el.clientHeight * 0.75 || !!win?.hasMoreAfter));
    if (atBottom.current) setUnseen(0);
    recordAnchor();
    if (!win || initialScroll.current) return;
    if (el.scrollTop < EDGE_PX && win.hasMoreBefore) {
      setLoadingOlder(true);
      void older(ids)
        .catch(() => toast.error("Older messages couldn't be loaded."))
        .finally(() => setLoadingOlder(false));
    } else if (el.scrollTop < 60 && !win.hasMoreBefore && Date.now() - byHand.current < 1500) void furtherRef.current();
    if (dist < EDGE_PX && win.hasMoreAfter) void newer(ids).catch(() => undefined);
    maybeMarkRead();
  }, [ids, recordAnchor, maybeMarkRead]);

  // After every change to what's shown: keep the view where it was.
  const prevLast = useRef(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !w) return;
    if (initialScroll.current) {
      if (ids.includes(useRoomsStore.getState().jump?.roomId ?? "")) return; // the jump places it
      scrollToBottom();
      if (w.hasMoreAfter) return; // from last time, further back: the latest are on their way
      initialScroll.current = false;
      prevLast.current = lastSeq;
      recordAnchor();
      maybeMarkRead();
      return;
    }
    if (atBottom.current) {
      pin(el);
    } else if (anchor.current) {
      const row = el.querySelector<HTMLElement>(`[data-id="${CSS.escape(anchor.current.id)}"]`);
      if (row) {
        const delta = row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.current.offset;
        if (Math.abs(delta) > 0.5) el.scrollTop += delta;
      }
      const was = prevLast.current;
      if (lastSeq > was && was) setUnseen((n) => n + (ids.length > 1 ? w.messages.filter((m) => stamp(m.created_at) > was).length : lastSeq - was));
    }
    prevLast.current = lastSeq;
    recordAnchor();
    maybeMarkRead();
    // A first page that doesn't fill the view: fetch more.
    if (el.scrollHeight <= el.clientHeight + 20 && w.hasMoreBefore) void older(ids).catch(() => undefined);
  }, [w, pending.length, ids, lastSeq, scrollToBottom, recordAnchor, maybeMarkRead]);

  // Stay at the bottom while pictures settle, and when the view itself gets
  // shorter or taller: the phone's keyboard, its suggestion strip, a box
  // growing to several lines. A view that only shrinks fires no scroll event,
  // so without this the latest messages slid under the box.
  useEffect(() => {
    const el = scroller.current;
    const inner = el?.firstElementChild;
    if (!el || !inner || typeof ResizeObserver === "undefined") return;
    let height = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const was = height;
      height = el.clientHeight;
      if (atBottom.current) {
        pin(el);
      } else if (height !== was) {
        // Reading further up: what was at the bottom edge stays there.
        el.scrollTop += was - height;
      }
    });
    ro.observe(inner);
    ro.observe(el);
    return () => ro.disconnect();
  }, [roomId]);

  // Sending something brings you back to the latest.
  const prevPending = useRef(pending.length);
  useEffect(() => {
    if (pending.length > prevPending.current) {
      if (laid(ids)?.hasMoreAfter) void toTail(ids);
      atBottom.current = true;
      requestAnimationFrame(scrollToBottom);
    }
    prevPending.current = pending.length;
  }, [pending.length, ids, scrollToBottom]);

  // ---- go to a message (search, kept, a quote) ----
  useEffect(() => {
    if (!jump || !ids.includes(jump.roomId)) return;
    const fail = () => {
      toast.error("That message couldn't be loaded.");
      useRoomsStore.getState().clearJump();
      if (!laid(ids)) openTail(ids).catch(() => setError(true));
    };
    if (!w) {
      if (jumpTried.current === jump.nonce) return;
      jumpTried.current = jump.nonce;
      atBottom.current = false;
      around(ids, jump.roomId, jump.seq).catch(fail);
      return;
    }
    const el = scroller.current;
    const target = w.messages.find((m) => m.room_id === jump.roomId && m.seq === jump.seq);
    const row = target && el?.querySelector<HTMLElement>(`[data-id="${CSS.escape(target.id)}"]`);
    if (row && el) {
      initialScroll.current = false;
      atBottom.current = false;
      row.scrollIntoView({ block: "center" });
      setFlashId(target.id);
      window.setTimeout(() => setFlashId((h) => (h === target.id ? null : h)), 1800);
      useRoomsStore.getState().clearJump();
      recordAnchor();
      onScroll();
      return;
    }
    if (jumpTried.current === jump.nonce) {
      initialScroll.current = false;
      toast.info("That message isn't here any more.");
      useRoomsStore.getState().clearJump();
      return;
    }
    jumpTried.current = jump.nonce;
    atBottom.current = false;
    around(ids, jump.roomId, jump.seq).catch(fail);
  }, [jump, w, ids, recordAnchor, onScroll]);

  const toLatest = () => {
    if (w?.hasMoreAfter) {
      void toTail(ids).then(() => {
        atBottom.current = true;
        requestAnimationFrame(scrollToBottom);
      });
    } else {
      scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
      atBottom.current = true;
      setUnseen(0);
    }
  };

  const onJump = useCallback(
    (seq: number, id?: string, from = roomId) => {
      const win = useRoomsStore.getState().windows[from];
      const hit = win?.messages.find((m) => (id ? m.id === id : m.seq === seq));
      if (hit) useRoomsStore.getState().requestJump(from, hit.seq);
      else if (seq > 0) useRoomsStore.getState().requestJump(from, seq);
      else toast.info("That message is further back than what's here.");
    },
    [roomId],
  );
  const listCtx = useMemo<MessageCtx>(() => ({ ...ctx, onJump }), [ctx, onJump]);

  // ---- gestures and keys ----
  const ctxRef = useRef(listCtx);
  ctxRef.current = listCtx;
  const messageOf = useCallback(
    (id: string) => {
      const all = useRoomsStore.getState().windows;
      return ids.flatMap((r) => all[r]?.messages ?? []).find((m) => m.id === id && !m.deleted);
    },
    [ids],
  );
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    return watchGestures(el, {
      canReply: () => !ctxRef.current.readOnly,
      onReply: (id) => {
        const m = messageOf(id);
        if (m && rightsIn(ctxRef.current.roomOf(m)).reply) ctxRef.current.onReply(m);
      },
      onHeart: (id, at) => {
        const m = messageOf(id);
        if (!m || ctxRef.current.readOnly || !rightsIn(ctxRef.current.roomOf(m)).react) return;
        const had = m.reactions.some((r) => r.emoji === "❤️" && r.user_ids.includes(ctxRef.current.meId));
        if (!had) heartAt(at);
        toggleReaction(m, "❤️", ctxRef.current.meId);
      },
      onLift: (id, box) => {
        const m = messageOf(id);
        if (m) ctxRef.current.onLift(m, box);
      },
      onTap: (row) => {
        const was = row.hasAttribute("data-t");
        el.querySelectorAll("[data-t]").forEach((x) => x.removeAttribute("data-t"));
        if (!was) row.setAttribute("data-t", "");
      },
    });
  }, [messageOf]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    hand();
    const t = e.target as HTMLElement;
    const here = t.closest<HTMLElement>("[data-w]");
    if (t !== scroller.current && t !== here) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const all = [...(scroller.current?.querySelectorAll<HTMLElement>("[data-w]") ?? [])];
      if (!all.length) return;
      e.preventDefault();
      const at = here ? all.indexOf(here) + (e.key === "ArrowUp" ? -1 : 1) : all.length - 1;
      const next = all[Math.max(0, Math.min(all.length - 1, at))];
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: "nearest" });
    } else if (here && (e.key === "Enter" || e.key === " " || e.key === "ContextMenu")) {
      const m = messageOf(here.closest<HTMLElement>("[data-id]")?.dataset.id ?? "");
      if (!m) return;
      e.preventDefault();
      ctx.onLift(m, here);
    }
  };

  // Still not gone after a moment: "Sending…" under it.
  const [, tick] = useState(0);
  const waiting = pending.some((p) => p.status === "sending");
  useEffect(() => {
    if (!waiting) return;
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [waiting]);

  if (error && !w) {
    return (
      <EmptyState
        className="m-auto"
        title="The messages couldn't be loaded"
        action={
          <Button
            onClick={() => {
              setError(false);
              toTail(ids).catch(() => setError(true));
            }}
          >
            Try again
          </Button>
        }
      />
    );
  }

  const showPending = !!w && !w.hasMoreAfter;
  const lastMine = latest?.kind === "user" && latest.author_id === ctx.meId;
  const typers = writers.flatMap((x) => Object.keys(x)).filter((id) => id !== ctx.meId);
  const typingWords = typers.length ? `${typers.length > 2 ? "Several people are" : typers.length === 2 ? `${nameList(typers.map((id) => shortName(ctx.users, id)))} are` : `${shortName(ctx.users, typers[0])} is`} writing` : "";

  return (
    <div className="rm-feed-box">
      <div ref={scroller} onScroll={onScroll} onWheel={hand} onTouchMove={hand} onKeyDown={onKeyDown} className="rm-feed promptly-scroll" role="log" aria-label={`Messages in ${title}`} aria-live="off" tabIndex={0}>
        <div className="rm-feed-in">
          {!w ? (
            <FeedSkeleton />
          ) : (
            <>
              {w.hasMoreBefore ? <div className="flex h-11 items-center justify-center">{loadingOlder && <span className="ui-spin" role="status" aria-label="Loading older messages" />}</div> : (
                <Beginning room={room} title={title} app={isOutside(room) ? ctx.appName(appOf(room)) : null} empty={!w.messages.length && !pending.length} solo={!ctx.group}>
                  {askable.length > 0 &&
                    (asking ? (
                      <span className="ui-spin" role="status" aria-label="Looking for older messages" />
                    ) : (
                      <Button variant="ghost" size="sm" onClick={() => void furtherBack(true)}>
                        Look for older messages
                      </Button>
                    ))}
                </Beginning>
              )}
              {w.messages.map((m, i) => {
                const prev = w.messages[i - 1];
                const next = w.messages[i + 1];
                const newDay = !prev || !sameDay(prev.created_at, m.created_at);
                const later = !newDay && stamp(m.created_at) - stamp(prev.created_at) > GAP_MS;
                const newLine = i === firstNew;
                const app = ids.length > 1 && prev?.room_id !== m.room_id ? appOf(ctx.roomOf(m)) : null;
                return (
                  <Fragment key={m.id}>
                    {(newDay || later) && (
                      <div className="rm-sep" role={newDay ? "separator" : undefined}>
                        {newDay ? dayLabel(m.created_at) : timeOf(m.created_at)}
                      </div>
                    )}
                    {app && (
                      <div className="rm-via">
                        <AppMark app={app} name={ctx.appName(app)} size={18} />
                        On {ctx.appName(app)}
                      </div>
                    )}
                    {newLine && (
                      <div data-new-line className="rm-new" role="separator" aria-label="New messages">
                        New
                      </div>
                    )}
                    {m.kind === "system" ? (
                      <Line m={m} ctx={listCtx} words={lineWords(m)} />
                    ) : (
                      <Bubble m={m} first={newLine || !goesWith(prev, m)} last={!next || !goesWith(m, next) || i + 1 === firstNew} flash={flashId === m.id} ctx={listCtx} />
                    )}
                    {marks?.[m.id] && <Seen mark={marks[m.id]} ctx={ctx} onSeen={onSeen} />}
                  </Fragment>
                );
              })}
              {showPending &&
                pending.map((p, i) => (
                  <PendingBubble
                    key={p.client_id}
                    p={p}
                    ctx={listCtx}
                    first={i === 0 && !lastMine}
                    last={i === pending.length - 1}
                    late={Date.now() - Date.parse(p.created_at) > LATE_MS}
                    onRetry={() => void sendMessage(qc, p.room_id, p, p)}
                    onDiscard={() => discardPending(p)}
                  />
                ))}
              {showPending && thinking && <Dots ai words="Promptly is thinking" />}
              {showPending && typers.length > 0 && <Dots user={ctx.users[typers[0]]} words={typingWords} />}
            </>
          )}
        </div>
      </div>
      {(farFromBottom || unseen > 0) && w && (
        <button type="button" onClick={toLatest} className="rm-latest" aria-label={unseen > 0 ? `${newWords(unseen)}, go to the latest` : "Go to the latest"}>
          <ArrowDown aria-hidden />
          {unseen > 0 && newWords(unseen)}
        </button>
      )}
      <span className="sr-only" aria-live="polite">
        {unseen > 0 ? newWords(unseen) : typingWords}
      </span>
    </div>
  );
}

const newWords = (n: number) => `${n} new message${n === 1 ? "" : "s"}`;

/** Under your message: the faces of who has read up to here with "Seen", or how
 *  far the latest has got. In a group a press tells who. */
function Seen({ mark, ctx, onSeen }: { mark: ReceiptMark; ctx: MessageCtx; onSeen: (ids: string[]) => void }) {
  if (!mark.seenBy.length) {
    return mark.state ? <div className="rm-seen" role="note">{RECEIPT_WORD[mark.state]}</div> : null;
  }
  const names = `Seen by ${nameList(mark.seenBy.map((id) => shortName(ctx.users, id)))}`;
  const what = (
    <>
      <span className="rm-faces" aria-hidden>
        {mark.seenBy.slice(0, FACES).map((id) => (
          <span key={id} data-face={id}>
            <UserAvatar user={ctx.users[id]} size={16} />
          </span>
        ))}
      </span>
      <span>{seenWords(mark, ctx.group)}</span>
    </>
  );
  return ctx.group ? (
    <button type="button" className="rm-seen ui-reach" aria-label={names} title={names} onClick={() => onSeen(mark.seenBy)}>
      {what}
    </button>
  ) : (
    <div className="rm-seen" role="note" aria-label={names}>
      {what}
    </div>
  );
}

/** Somebody has read on: their picture goes down to the newest message they've
 *  read, and one that wasn't there comes up. Not when a chat opens. */
function useFacesMove(scroller: React.RefObject<HTMLDivElement>, marks: Record<string, ReceiptMark> | null) {
  const was = useRef<Record<string, string> | null>(null);
  useLayoutEffect(() => {
    const before = was.current;
    const now: Record<string, string> = {};
    for (const [id, m] of Object.entries(marks ?? {})) for (const uid of m.seenBy) now[uid] = id;
    was.current = marks && now;
    const el = scroller.current;
    if (!before || !marks || !el || calm()) return;
    const foot = (id: string) => el.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.getBoundingClientRect().bottom;
    for (const [uid, id] of Object.entries(now)) {
      if (before[uid] === id) continue;
      const face = el.querySelector<HTMLElement>(`[data-face="${CSS.escape(uid)}"]`);
      if (!face?.animate) continue;
      const [from, to] = [before[uid] ? foot(before[uid]) : undefined, foot(id)];
      // From far up it only comes the last part of the way.
      const by = from === undefined || to === undefined ? 0 : Math.max(-160, Math.min(0, from - to));
      face.animate([{ transform: by ? `translateY(${by}px)` : "scale(0.5)", opacity: by > -160 && by < 0 ? 1 : 0 }, { transform: "none", opacity: 1 }], { duration: by ? 420 : 260, easing: EASE });
      const word = face.closest(".rm-seen")?.lastElementChild;
      word?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
    }
  }, [marks, scroller]);
}

/** The top of a chat, when there is nothing older. */
function Beginning({ room, title, app, empty, solo, children }: { room: Room; title: string; app: string | null; empty: boolean; solo: boolean; children?: ReactNode }) {
  const later = (room.from_seq ?? 0) > 0;
  if (app) {
    return (
      <div className={cn("rm-begin", empty && "rm-begin-empty")}>
        {empty && <h2>{`Say something to ${title}`}</h2>}
        {empty && isOutside(room) && <p className="mb-2">Nothing of this chat has come over. What was said before is still in {app}.</p>}
        <p>This chat is on {app}. What you write goes there, from your own account. Promptly's AI never reads it.</p>
        {children && <div className="mt-2 flex min-h-9 items-center justify-center">{children}</div>}
      </div>
    );
  }
  return (
    <div className={cn("rm-begin", empty && "rm-begin-empty")}>
      {empty && <h2>{later ? "Nothing yet since you came" : `Say something to ${title}`}</h2>}
      <p>
        {later ? "You see what's said from the day you came. " : ""}
        Only {solo ? "the two of you" : "the people in it"} can read this. Write <b>@promptly</b> to ask Promptly: it sees that one message, and the one you answer with it, and nothing else.
      </p>
    </div>
  );
}

/** The shape of a chat while its messages load. */
function FeedSkeleton() {
  const rows: [boolean, string][] = [
    [false, "w-52"],
    [true, "w-44"],
    [false, "w-64"],
    [false, "w-36"],
    [true, "w-56"],
    [false, "w-48"],
  ];
  return (
    <div className="flex flex-col gap-3 pb-2" role="status" aria-label="Loading messages">
      {rows.map(([own, width], i) => (
        <Skeleton key={i} className={cn("h-10 !rounded-[20px]", width, own && "self-end")} />
      ))}
    </div>
  );
}
