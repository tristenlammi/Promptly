/**
 * What's been said, newest at the bottom. One scroll container holding the
 * chat's loaded run of messages (300 at most: paging trims the far end), so
 * it stays light on a cheap phone. The message at the top of the view is what
 * keeps its place when older ones come in or the far end goes.
 */
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { Message, Room } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import { Skeleton } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";

import { discardPending, sendMessage, toggleReaction } from "../actions";
import { loadAround, loadNewer, loadOlder, loadTail, patchRoom, refreshLinks, refreshTail, shortName } from "../cache";
import { nameList } from "../chats";
import { dayLabel, sameDay, timeOf } from "../format";
import { heartAt, watchGestures } from "../gestures";
import { clearRoomNotifications, readingNow, tellRead } from "../live";
import { calm, EASE } from "../motion";
import { FACES, RECEIPT_WORD, receiptMarks, seenWords, type ReceiptMark } from "../receipts";
import { useRoomsStore, type PendingMessage } from "../store";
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
  if (prev.kind !== m.kind || prev.author_id !== m.author_id || !sameDay(prev.created_at, m.created_at)) return false;
  return stamp(m.created_at) - stamp(prev.created_at) < GROUP_MS;
}

export function Feed({ room, title, ctx, lineWords, onSeen }: { room: Room; title: string; ctx: MessageCtx; lineWords: (m: Message) => string; onSeen: (ids: string[]) => void }) {
  const roomId = room.id;
  const qc = useQueryClient();
  const w = useRoomsStore((s) => s.windows[roomId]);
  const pending = useRoomsStore((s) => s.pending[roomId]) ?? EMPTY_PENDING;
  const typing = useRoomsStore((s) => s.typing[roomId]) ?? NO_TYPING;
  const thinking = useRoomsStore((s) => !!s.thinking[roomId]);
  const jump = useRoomsStore((s) => s.jump);
  // Who has seen what, only at the live end: scrolled back it says nothing.
  const marks = useMemo(() => (w && !w.hasMoreAfter ? receiptMarks(w.messages, room.receipts, ctx.meId) : null), [w, room.receipts, ctx.meId]);

  const scroller = useRef<HTMLDivElement>(null);
  useFacesMove(scroller, marks);
  const atBottom = useRef(true);
  const anchor = useRef<{ id: string; offset: number } | null>(null);
  const initialScroll = useRef(true);
  const roomRef = useRef(room);
  roomRef.current = room;
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [farFromBottom, setFarFromBottom] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [error, setError] = useState(false);
  // Where you'd read to when you opened it: the "New" line stays there.
  const [newAfter] = useState<number | null>(() => (room.unread > 0 ? room.last_read_seq : null));
  const jumpTried = useRef<number | null>(null);

  // ---- open ----
  useEffect(() => {
    // (The chat is keyed by room: this mounts fresh for each.)
    const r = roomRef.current;
    const st = useRoomsStore.getState();
    const j = st.jump;
    const p =
      j && j.roomId === roomId
        ? Promise.resolve() // the jump below loads around its target
        : st.windows[roomId]
          ? refreshTail(roomId)
          : r.unread > 45
            ? loadAround(roomId, r.last_read_seq + 1)
            : loadTail(roomId);
    p.catch(() => setError(true));
    return () => {
      if (readingNow.roomId === roomId) readingNow.roomId = null;
    };
  }, [roomId]);

  const messages = w?.messages;
  const lastSeq = messages?.[messages.length - 1]?.seq ?? 0;

  // ---- read ----
  const markTimer = useRef<number | null>(null);
  const maybeMarkRead = useCallback(() => {
    const win = useRoomsStore.getState().windows[roomId];
    const visible = document.visibilityState === "visible" && document.hasFocus();
    const reading = visible && atBottom.current && !!win && !win.hasMoreAfter;
    readingNow.roomId = reading ? roomId : readingNow.roomId === roomId ? null : readingNow.roomId;
    if (!reading || !win) return;
    const seq = win.messages[win.messages.length - 1]?.seq ?? 0;
    const r = roomRef.current;
    if (!seq || (seq <= r.last_read_seq && r.unread === 0)) return;
    if (markTimer.current) window.clearTimeout(markTimer.current);
    markTimer.current = window.setTimeout(() => {
      patchRoom(qc, roomId, (cur) => ({ ...cur, last_read_seq: Math.max(cur.last_read_seq, seq), unread: 0, mentions: 0 }));
      tellRead(roomId, seq);
      clearRoomNotifications(roomId);
    }, 400);
  }, [qc, roomId]);

  // Links to pictures run out half a day after they were loaded: a page left
  // open gets fresh ones (now, when you come back, and every ten minutes).
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible") void refreshLinks(roomId).catch(() => undefined);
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
  }, [roomId, w?.version]);

  // Opening a chat clears its notification.
  useEffect(() => clearRoomNotifications(roomId), [roomId]);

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
  const scrollToBottom = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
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

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const win = useRoomsStore.getState().windows[roomId];
    atBottom.current = dist < 48 && !win?.hasMoreAfter;
    setFarFromBottom(dist > el.clientHeight * 0.75 || !!win?.hasMoreAfter);
    if (atBottom.current) setUnseen(0);
    recordAnchor();
    if (!win || initialScroll.current) return;
    if (el.scrollTop < EDGE_PX && win.hasMoreBefore) {
      setLoadingOlder(true);
      void loadOlder(roomId)
        .catch(() => toast.error("Older messages couldn't be loaded."))
        .finally(() => setLoadingOlder(false));
    }
    if (dist < EDGE_PX && win.hasMoreAfter) void loadNewer(roomId).catch(() => undefined);
    maybeMarkRead();
  }, [roomId, recordAnchor, maybeMarkRead]);

  // After every change to what's shown: keep the view where it was.
  const prevLast = useRef(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !w) return;
    if (initialScroll.current) {
      if (useRoomsStore.getState().jump?.roomId === roomId) return; // the jump places it
      initialScroll.current = false;
      const line = el.querySelector<HTMLElement>("[data-new-line]");
      const lineTop = line ? line.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0;
      if (line && el.scrollHeight - lineTop > el.clientHeight * 0.7) {
        el.scrollTop = Math.max(0, lineTop - el.clientHeight * 0.3);
        // All of it may be in view: then nothing scrolls, and it's read.
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      } else {
        scrollToBottom();
      }
      prevLast.current = lastSeq;
      recordAnchor();
      maybeMarkRead();
      return;
    }
    if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
    } else if (anchor.current) {
      const row = el.querySelector<HTMLElement>(`[data-id="${CSS.escape(anchor.current.id)}"]`);
      if (row) {
        const delta = row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.current.offset;
        if (Math.abs(delta) > 0.5) el.scrollTop += delta;
      }
      if (lastSeq > prevLast.current && prevLast.current) setUnseen((n) => n + (lastSeq - prevLast.current));
    }
    prevLast.current = lastSeq;
    recordAnchor();
    maybeMarkRead();
    // A first page that doesn't fill the view: fetch more.
    if (el.scrollHeight <= el.clientHeight + 20 && w.hasMoreBefore) void loadOlder(roomId).catch(() => undefined);
  }, [w, pending.length, roomId, lastSeq, scrollToBottom, recordAnchor, maybeMarkRead]);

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
        el.scrollTop = el.scrollHeight;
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
      if (useRoomsStore.getState().windows[roomId]?.hasMoreAfter) void loadTail(roomId);
      atBottom.current = true;
      requestAnimationFrame(scrollToBottom);
    }
    prevPending.current = pending.length;
  }, [pending.length, roomId, scrollToBottom]);

  // ---- go to a message (search, kept, a quote) ----
  useEffect(() => {
    if (!jump || jump.roomId !== roomId) return;
    const fail = () => {
      toast.error("That message couldn't be loaded.");
      useRoomsStore.getState().clearJump();
    };
    if (!w) {
      if (jumpTried.current === jump.nonce) return;
      jumpTried.current = jump.nonce;
      atBottom.current = false;
      loadAround(roomId, jump.seq).catch(fail);
      return;
    }
    const el = scroller.current;
    const target = w.messages.find((m) => m.seq === jump.seq);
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
    loadAround(roomId, jump.seq).catch(fail);
  }, [jump, w, roomId, recordAnchor, onScroll]);

  const toLatest = () => {
    if (w?.hasMoreAfter) {
      void loadTail(roomId).then(() => {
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
    (seq: number, id?: string) => {
      const win = useRoomsStore.getState().windows[roomId];
      const hit = win?.messages.find((m) => (id ? m.id === id : m.seq === seq));
      if (hit) useRoomsStore.getState().requestJump(roomId, hit.seq);
      else if (seq > 0) useRoomsStore.getState().requestJump(roomId, seq);
      else toast.info("That message is further back than what's here.");
    },
    [roomId],
  );
  const listCtx = useMemo<MessageCtx>(() => ({ ...ctx, onJump }), [ctx, onJump]);

  // ---- gestures and keys ----
  const ctxRef = useRef(listCtx);
  ctxRef.current = listCtx;
  const messageOf = useCallback((id: string) => useRoomsStore.getState().windows[roomId]?.messages.find((m) => m.id === id && !m.deleted), [roomId]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    return watchGestures(el, {
      canReply: () => !ctxRef.current.readOnly,
      onReply: (id) => {
        const m = messageOf(id);
        if (m) ctxRef.current.onReply(m);
      },
      onHeart: (id, at) => {
        const m = messageOf(id);
        if (!m || ctxRef.current.readOnly) return;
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
              loadTail(roomId).catch(() => setError(true));
            }}
          >
            Try again
          </Button>
        }
      />
    );
  }

  const showPending = !!w && !w.hasMoreAfter;
  const lastShown = messages?.[messages.length - 1];
  const lastMine = lastShown?.kind === "user" && lastShown.author_id === ctx.meId;
  const typers = Object.keys(typing).filter((id) => id !== ctx.meId);
  const typingWords = typers.length ? `${typers.length > 2 ? "Several people are" : typers.length === 2 ? `${nameList(typers.map((id) => shortName(ctx.users, id)))} are` : `${shortName(ctx.users, typers[0])} is`} writing` : "";

  return (
    <div className="rm-feed-box">
      <div ref={scroller} onScroll={onScroll} onKeyDown={onKeyDown} className="rm-feed promptly-scroll" role="log" aria-label={`Messages in ${title}`} aria-live="off" tabIndex={0}>
        <div className="rm-feed-in">
          {!w ? (
            <FeedSkeleton />
          ) : (
            <>
              {w.hasMoreBefore ? <div className="flex h-11 items-center justify-center">{loadingOlder && <span className="ui-spin" role="status" aria-label="Loading older messages" />}</div> : <Beginning room={room} title={title} empty={!w.messages.length && !pending.length} solo={!ctx.group} />}
              {w.messages.map((m, i) => {
                const prev = w.messages[i - 1];
                const next = w.messages[i + 1];
                const newDay = !prev || !sameDay(prev.created_at, m.created_at);
                const later = !newDay && stamp(m.created_at) - stamp(prev.created_at) > GAP_MS;
                const isNew = (x: Message, before?: Message) => newAfter !== null && x.seq > newAfter && (!before || before.seq <= newAfter) && !(x.kind === "user" && x.author_id === ctx.meId);
                const newLine = isNew(m, prev);
                return (
                  <Fragment key={m.id}>
                    {(newDay || later) && (
                      <div className="rm-sep" role={newDay ? "separator" : undefined}>
                        {newDay ? dayLabel(m.created_at) : timeOf(m.created_at)}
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
                      <Bubble m={m} first={newLine || !goesWith(prev, m)} last={!next || !goesWith(m, next) || isNew(next, m)} flash={flashId === m.id} ctx={listCtx} />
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
                    onRetry={() => void sendMessage(qc, roomId, p, p)}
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
function Beginning({ room, title, empty, solo }: { room: Room; title: string; empty: boolean; solo: boolean }) {
  const later = (room.from_seq ?? 0) > 0;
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
