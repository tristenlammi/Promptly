/**
 * The Rooms live feed: the shared Rooms stream (``./stream``, one SSE
 * connection per tab, also used by voice) applied to the bootstrap cache +
 * the message windows while the Rooms app is open. Every reconnect after
 * the first refetches the bootstrap and the open room's tail so a drop
 * never loses messages.
 */
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { groupLineOf, roomsApi, type Bootstrap, type Message, type RoomEvent } from "@/api/rooms";

import { togetherWith } from "./apps/model";
import { BOOTSTRAP_KEY, findRoom, patchRoom, refreshTail, removeRoom, updateBootstrap, upsertRoom, withRoom } from "./cache";
import { previewOf, sendWaiting } from "./actions";
import { COMING_KEY } from "./chatActions";
import { useRoomsStore } from "./store";
import { subscribeRoomsStream } from "./stream";
import { MY_LIVE_KEY } from "./whereabouts";

/** Who may be the same person (``apps/Same.tsx``). */
export const SAME_KEY = ["rooms", "same"] as const;

/** What the person is reading right now (visible + focused + at the bottom):
 *  those messages don't count as unread. Set by the message list. */
export const readingNow = { rooms: [] as string[] };

export function useRoomsEvents(openRoomId: string | null) {
  const qc = useQueryClient();
  const openRef = useRef(openRoomId);
  openRef.current = openRoomId;

  useEffect(() => {
    const resync = () => {
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      const open = openRef.current;
      if (!open) return;
      const b = qc.getQueryData<Bootstrap>(BOOTSTRAP_KEY);
      const room = findRoom(b, open)?.room;
      // One person's chats of several apps are open together.
      for (const id of b && room ? togetherWith(b, room).map((r) => r.id) : [open]) void refreshTail(id).catch(() => undefined);
    };

    // Back on the network: what didn't send goes again by itself (the server
    // knows each message by its client id, so nothing is sent twice).
    const resend = () => sendWaiting(qc);
    const unsubscribe = subscribeRoomsStream({
      onEvent: (ev) => applyRoomEvent(qc, ev),
      onReconnect: () => {
        resync();
        resend();
      },
    });
    window.addEventListener("online", resend);

    // Coming back to the window: catch up even if the stream looked alive.
    let lastFocus = 0;
    const onFocus = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastFocus < 5000) return;
      lastFocus = now;
      resync();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);

    return () => {
      unsubscribe();
      window.removeEventListener("online", resend);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [qc]);
}

let bootstrapRefetchTimer: ReturnType<typeof setTimeout> | null = null;
function refetchBootstrapSoon(qc: QueryClient) {
  if (bootstrapRefetchTimer) return;
  bootstrapRefetchTimer = setTimeout(() => {
    bootstrapRefetchTimer = null;
    void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
  }, 300);
}

/** What hangs on a message elsewhere on the page: the photos and plans behind
 *  the chat's name, what's coming up in the list, somebody's place. */
function lookAgain(qc: QueryClient, m: Message, edited = false) {
  if (m.attachments.length || m.deleted) {
    void qc.invalidateQueries({ queryKey: ["rooms", "media", m.room_id] });
    void qc.invalidateQueries({ queryKey: ["rooms", "media-files", m.room_id] });
  }
  if (m.meta?.event_id) {
    void qc.invalidateQueries({ queryKey: COMING_KEY });
    void qc.invalidateQueries({ queryKey: ["calendar", "room-upcoming", m.room_id] });
  } else if (m.poll || m.meta?.poll) void qc.invalidateQueries({ queryKey: COMING_KEY });
  if (m.meta?.live) {
    if (edited) void qc.invalidateQueries({ queryKey: ["rooms", "live", m.id] });
    void qc.invalidateQueries({ queryKey: MY_LIVE_KEY });
  }
  if (edited) void qc.invalidateQueries({ queryKey: ["rooms", "pins", m.room_id] });
}

export function applyRoomEvent(qc: QueryClient, ev: RoomEvent) {
  const store = useRoomsStore.getState();
  const b = qc.getQueryData<Bootstrap>(BOOTSTRAP_KEY);
  switch (ev.type) {
    case "message": {
      const m = ev.message;
      store.upsertMessage(m);
      lookAgain(qc, m);
      if (m.author_id) store.clearTyping(m.room_id, m.author_id);
      if (m.kind === "promptly") store.setThinking(m.room_id, false);
      const found = findRoom(b, m.room_id);
      if (!found) {
        refetchBootstrapSoon(qc);
        return;
      }
      if (m.author_id && b && !b.users[m.author_id]) refetchBootstrapSoon(qc);
      const mine = !!b && m.author_id === b.me.id && m.kind === "user";
      const reading = readingNow.rooms.includes(m.room_id);
      // It has reached this device: "Delivered" for whoever sent it.
      if (found.room.receipts && found.room.kind !== "bridge" && !mine && m.kind === "user") deliveredSoon(m.room_id, m.seq);
      patchRoom(qc, m.room_id, (r) => {
        const fresh = m.seq > r.last_seq;
        const next = {
          ...r,
          last_seq: Math.max(r.last_seq, m.seq),
          last_message_at: fresh ? m.created_at : r.last_message_at,
          preview: fresh ? previewOf(m) : r.preview,
        };
        // A line about the group ("Ann added Bob") isn't news to whoever was
        // up to date, unless it's about them: the server counts it the same.
        if (fresh && m.kind === "system") {
          const forMe = !!b && (groupLineOf(m)?.people ?? []).includes(b.me.id);
          return forMe ? { ...next, unread: r.unread + 1 } : r.last_read_seq >= m.seq - 1 ? { ...next, last_read_seq: m.seq, unread: 0 } : { ...next, unread: r.unread + 1 };
        }
        if (!fresh) return next;
        if (mine || reading) return { ...next, last_read_seq: Math.max(r.last_read_seq, mine ? m.seq : r.last_read_seq) };
        const mentioned = !!b && m.mentions.includes(b.me.id);
        return { ...next, unread: r.unread + 1, mentions: r.mentions + (mentioned ? 1 : 0) };
      });
      // A chat you'd put away comes back when somebody writes, in a topic too.
      if (m.kind !== "system") {
        const home = found.space ? found.space.main_room_id : m.room_id;
        if (home && findRoom(b, home)?.room.hidden) patchRoom(qc, home, (r) => ({ ...r, hidden: false }));
      }
      if (!found.space) {
        updateBootstrap(qc, (cur) => {
          const at = cur.dms.findIndex((r) => r.id === m.room_id);
          if (at <= 0) return cur;
          const dms = cur.dms.slice();
          const [r] = dms.splice(at, 1);
          return { ...cur, dms: [r, ...dms] };
        });
      }
      return;
    }
    case "message_edit": {
      // Sent to the whole room, so a poll in it carries nobody's own vote.
      const had = ev.message.poll && !ev.message.poll.mine ? store.windows[ev.message.room_id]?.messages.find((x) => x.id === ev.message.id)?.poll?.mine : undefined;
      // The same for "Promptly couldn't answer", which only you are told.
      const unanswered = store.windows[ev.message.room_id]?.messages.find((x) => x.id === ev.message.id)?.meta?.unanswered;
      const m = { ...ev.message, ...(had ? { poll: { ...ev.message.poll!, mine: had } } : {}), ...(unanswered && !ev.message.deleted ? { meta: { ...ev.message.meta, unanswered } } : {}) };
      store.upsertMessage(m);
      lookAgain(qc, m, true);
      if (findRoom(b, m.room_id)?.room.last_seq === m.seq) patchRoom(qc, m.room_id, (r) => ({ ...r, preview: previewOf(m) }));
      return;
    }
    case "message_delete":
      store.patchMessage(ev.room_id, ev.id, (m) => ({ ...m, deleted: true, body: "", attachments: [], reactions: [], meta: {} }));
      void qc.invalidateQueries({ queryKey: ["rooms", "media", ev.room_id] });
      void qc.invalidateQueries({ queryKey: ["rooms", "pins", ev.room_id] });
      void qc.invalidateQueries({ queryKey: COMING_KEY });
      updateBootstrap(qc, (cur) => {
        const gone = store.windows[ev.room_id]?.messages.find((x) => x.id === ev.id);
        const room = findRoom(cur, ev.room_id)?.room;
        if (!gone || !room || room.last_seq !== gone.seq || !room.preview) return cur;
        return withRoom(cur, ev.room_id, (r) => ({ ...r, preview: { ...r.preview!, body: "", deleted: true, what: null } }));
      });
      return;
    case "reaction":
      store.patchMessage(ev.room_id, ev.message_id, (m) => ({ ...m, reactions: ev.reactions }));
      return;
    case "poll":
      // The count moved. Your own vote isn't in it (it's sent to the whole
      // room): what this page knows of it stays.
      store.patchMessage(ev.room_id, ev.message_id, (m) => ({ ...m, poll: { ...ev.poll, mine: m.poll?.mine } }));
      void qc.invalidateQueries({ queryKey: COMING_KEY });
      return;
    case "plan":
      for (const queryKey of [["calendar", "event", ev.event_id], ["calendar", "room-upcoming"], COMING_KEY]) void qc.invalidateQueries({ queryKey });
      return;
    case "read":
      // Read on another of your devices (or from a notification's "Mark as
      // read"): this device's notification for the room goes too.
      if (ev.seq >= (findRoom(b, ev.room_id)?.room.last_seq ?? Infinity)) clearRoomNotifications(ev.room_id);
      patchRoom(qc, ev.room_id, (r) =>
        ev.seq >= r.last_seq
          ? { ...r, last_read_seq: ev.seq, unread: 0, mentions: 0 }
          : { ...r, last_read_seq: Math.max(r.last_read_seq, ev.seq), unread: Math.max(0, r.last_seq - ev.seq) },
      );
      return;
    case "receipt":
      // A list that's on its way may have been made before this: ask again, or
      // it would put "Seen" back to "Delivered".
      if (qc.isFetching({ queryKey: BOOTSTRAP_KEY })) refetchBootstrapSoon(qc);
      patchRoom(qc, ev.room_id, (r) => {
        const was = r.receipts?.[ev.user_id];
        return {
          ...r,
          receipts: {
            ...(r.receipts ?? {}),
            [ev.user_id]: { read: Math.max(was?.read ?? 0, ev.read), delivered: Math.max(was?.delivered ?? 0, ev.delivered) },
          },
        };
      });
      return;
    case "typing":
      if (b && ev.user_id === b.me.id) return;
      store.setTyping(ev.room_id, ev.user_id);
      return;
    case "promptly_thinking":
      store.setThinking(ev.room_id, ev.on);
      return;
    case "room":
      if (!upsertRoom(qc, ev.room, ev.users)) refetchBootstrapSoon(qc);
      // Someone in it this page has no name for: fetch the names.
      else if ((ev.room.members ?? []).some((id) => !qc.getQueryData<Bootstrap>(BOOTSTRAP_KEY)?.users[id])) refetchBootstrapSoon(qc);
      return;
    case "room_delete":
      removeRoom(qc, ev.room_id);
      return;
    case "space":
      refetchBootstrapSoon(qc);
      return;
    case "apps":
      void qc.invalidateQueries({ queryKey: SAME_KEY });
      refetchBootstrapSoon(qc);
      return;
    case "outside_person":
      updateBootstrap(qc, (cur) => ({ ...cur, users: { ...cur.users, [ev.person.id]: ev.person } }));
      return;
    case "outside_gone":
      for (const id of ev.room_ids) removeRoom(qc, id);
      return;
    case "space_delete":
      updateBootstrap(qc, (cur) => ({ ...cur, spaces: cur.spaces.filter((s) => s.id !== ev.space_id) }));
      return;
  }
}

// One "it's here" per conversation for a burst of messages.
const deliveredTimers = new Map<string, { seq: number; timer: ReturnType<typeof setTimeout> }>();
function deliveredSoon(roomId: string, seq: number) {
  const cur = deliveredTimers.get(roomId);
  if (cur) {
    cur.seq = Math.max(cur.seq, seq);
    return;
  }
  const entry = {
    seq,
    timer: setTimeout(() => {
      deliveredTimers.delete(roomId);
      void roomsApi.markDelivered(roomId, entry.seq).catch(() => undefined);
    }, 400),
  };
  deliveredTimers.set(roomId, entry);
}

/** You've read up to here. The others see "Seen" by it, so on a line that drops
 *  it's said again: this page itself already counts it as read. */
export function tellRead(roomId: string, seq: number, tries = 0): void {
  void roomsApi.markRead(roomId, seq, true).catch(() => {
    if (tries < 5) setTimeout(() => tellRead(roomId, seq, tries + 1), 2000 * 2 ** tries);
  });
}

/** Clear a room's stacked push notification from the tray (it's been read). */
export function clearRoomNotifications(roomId: string): void {
  if (!("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.ready
    .then((reg) => reg.getNotifications({ tag: `room:${roomId}` }))
    .then((list) => list.forEach((n) => n.close()))
    .catch(() => undefined);
}
