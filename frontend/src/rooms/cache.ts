import type { QueryClient } from "@tanstack/react-query";

import { roomsApi, type Bootstrap, type Message, type NotifyLevel, type Room, type RoomUser, type Space } from "@/api/rooms";

import { isOutside, modeOf, ownMode } from "./apps/model";
import { isMuted } from "./receipts";
import { useRoomsStore } from "./store";

export const BOOTSTRAP_KEY = ["rooms", "bootstrap"] as const;

export function updateBootstrap(qc: QueryClient, fn: (b: Bootstrap) => Bootstrap) {
  qc.setQueryData<Bootstrap>(BOOTSTRAP_KEY, (b) => (b ? fn(b) : b));
}

/** Change one room wherever it lives (a space's rooms or the DM list). */
export function patchRoom(qc: QueryClient, roomId: string, patch: (r: Room) => Room) {
  updateBootstrap(qc, (b) => withRoom(b, roomId, patch));
}

export function withRoom(b: Bootstrap, roomId: string, patch: (r: Room) => Room): Bootstrap {
  return {
    ...b,
    spaces: b.spaces.map((s) =>
      s.rooms.some((r) => r.id === roomId) ? { ...s, rooms: s.rooms.map((r) => (r.id === roomId ? patch(r) : r)) } : s,
    ),
    dms: b.dms.map((r) => (r.id === roomId ? patch(r) : r)),
  };
}

/** Add or update a room in the cached bootstrap. ``users``: names that
 *  came with it (a conversation a call just opened for you). */
export function upsertRoom(qc: QueryClient, room: Room, users?: Record<string, RoomUser>): boolean {
  const b = qc.getQueryData<Bootstrap>(BOOTSTRAP_KEY);
  if (!b) return false;
  if (room.space_id && !b.spaces.some((s) => s.id === room.space_id)) return false;
  updateBootstrap(qc, (cur) => {
    if (room.space_id) {
      return {
        ...cur,
        spaces: cur.spaces.map((s) => {
          if (s.id !== room.space_id) return s;
          const exists = s.rooms.some((r) => r.id === room.id);
          const rooms = exists ? s.rooms.map((r) => (r.id === room.id ? { ...r, ...room } : r)) : [...s.rooms, room];
          return { ...s, rooms: [...rooms].sort((a, z) => a.position - z.position) };
        }),
      };
    }
    const exists = cur.dms.some((r) => r.id === room.id);
    return {
      ...cur,
      users: users ? { ...users, ...cur.users } : cur.users,
      dms: exists ? cur.dms.map((r) => (r.id === room.id ? { ...r, ...room } : r)) : [room, ...cur.dms],
    };
  });
  return true;
}

export function removeRoom(qc: QueryClient, roomId: string) {
  updateBootstrap(qc, (b) => ({
    ...b,
    spaces: b.spaces.map((s) => ({ ...s, rooms: s.rooms.filter((r) => r.id !== roomId) })),
    dms: b.dms.filter((r) => r.id !== roomId),
  }));
  useRoomsStore.getState().dropRoom(roomId);
}

export function findRoom(b: Bootstrap | undefined, roomId: string | null | undefined): { room: Room; space: Space | null } | null {
  if (!b || !roomId) return null;
  for (const s of b.spaces) {
    const r = s.rooms.find((x) => x.id === roomId);
    if (r) return { room: r, space: s };
  }
  const dm = b.dms.find((x) => x.id === roomId);
  return dm ? { room: dm, space: null } : null;
}

/** What this reader calls somebody: the name in their own Contacts, else the
 *  one they sign in with. */
export function userName(users: Record<string, RoomUser> | undefined, id: string | null | undefined): string {
  if (!id) return "Someone";
  const u = users?.[id];
  return u?.name || u?.username || "Someone";
}

/** The same person in a word: "Dad" where the whole name is "Dad Lammers". */
export function shortName(users: Record<string, RoomUser> | undefined, id: string | null | undefined): string {
  return (id && users?.[id]?.short) || userName(users, id);
}

/** "Sam", "Sam, Alex and Jo" — a DM's name from its other members. */
export function dmTitle(b: Bootstrap | undefined, room: Room): string {
  if (room.name && (room.kind === "group" || isOutside(room))) return room.name;
  const others = (room.members ?? []).filter((id) => id !== b?.me.id);
  if (others.length === 0) return "Just you";
  if (others.length === 1) return userName(b?.users, others[0]);
  const names = others.map((id) => shortName(b?.users, id));
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} others`;
}

export function roomTitle(b: Bootstrap | undefined, room: Room): string {
  if (!room.space_id) return dmTitle(b, room);
  const group = b?.spaces.find((s) => s.id === room.space_id);
  // The group's own chat goes by the group's name; a topic by its own.
  return group && (group.main_room_id === room.id || group.rooms.length === 1) ? groupTitle(b, group) : room.name;
}

/** A group's name; without one, the people in it by the names you use. */
export function groupTitle(b: Bootstrap | undefined, group: Space): string {
  if (group.name) return group.name;
  const names = group.member_ids.filter((id) => id !== b?.me.id).map((id) => shortName(b?.users, id));
  if (!names.length) return "Just you";
  // (The same words as the server's notifications: ``names.people_words``.)
  if (names.length <= 3) return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}

export function effectiveNotify(room: Room, space: Space | null): NotifyLevel {
  // Muted for a while (the room, or its whole space) is "none" until then.
  if (isMuted(room.muted_until) || isMuted(space?.muted_until)) return "none";
  if (isOutside(room)) return ownMode(room) === "show" && !room.muted ? "all" : "none";
  return room.notify ?? space?.notify ?? "all";
}

export function totals(b: Bootstrap | undefined) {
  let total = 0;
  let dmUnread = 0;
  const spaces: Record<string, { unread: boolean; mentions: number }> = {};
  if (!b) return { total, dmUnread, spaces };
  for (const s of b.spaces) {
    let unread = false;
    let mentions = 0;
    for (const r of s.rooms) {
      if (r.hidden || modeOf(b, r) !== "show") continue;
      const n = effectiveNotify(r, s);
      if (r.unread > 0 && n === "all") unread = true;
      mentions += r.mentions;
      if (n === "all") total += r.unread;
      else if (n === "mentions") total += r.mentions;
    }
    spaces[s.id] = { unread, mentions };
  }
  for (const r of b.dms) {
    if (r.hidden || modeOf(b, r) !== "show" || effectiveNotify(r, null) === "none") continue;
    dmUnread += r.unread;
  }
  total += dmUnread;
  return { total, dmUnread, spaces };
}

// ---- message windows -------------------------------------------------

const inflight = new Map<string, Promise<unknown>>();

function once<T>(key: string, run: () => Promise<T>): Promise<T> {
  const cur = inflight.get(key) as Promise<T> | undefined;
  if (cur) return cur;
  const p = run().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export function loadTail(roomId: string) {
  return once(`tail:${roomId}`, async () => {
    const page = await roomsApi.messages(roomId, {});
    useRoomsStore.getState().setWindow(roomId, {
      messages: page.messages,
      hasMoreBefore: page.has_more_before,
      hasMoreAfter: false,
    });
  });
}

export function loadAround(roomId: string, seq: number) {
  return once(`around:${roomId}:${seq}`, async () => {
    const page = await roomsApi.messages(roomId, { around: seq });
    useRoomsStore.getState().setWindow(roomId, {
      messages: page.messages,
      hasMoreBefore: page.has_more_before,
      hasMoreAfter: page.has_more_after,
    });
  });
}

export function loadOlder(roomId: string) {
  return once(`older:${roomId}`, async () => {
    const w = useRoomsStore.getState().windows[roomId];
    const first = w?.messages[0];
    if (!w || !first || !w.hasMoreBefore) return;
    const page = await roomsApi.messages(roomId, { before: first.seq });
    useRoomsStore.getState().addPage(roomId, page.messages, "before", page.has_more_before);
  });
}

export function loadNewer(roomId: string) {
  return once(`newer:${roomId}`, async () => {
    const w = useRoomsStore.getState().windows[roomId];
    const last = w?.messages[w.messages.length - 1];
    if (!w || !last || !w.hasMoreAfter) return;
    const page = await roomsApi.messages(roomId, { after: last.seq });
    useRoomsStore.getState().addPage(roomId, page.messages, "after", page.has_more_after);
  });
}

/** After a reconnect / focus: fetch what we missed at the tail. */
export async function refreshTail(roomId: string) {
  const w = useRoomsStore.getState().windows[roomId];
  if (!w) return loadTail(roomId);
  if (w.hasMoreAfter) return; // reading history; "Jump to latest" reloads
  const last = w.messages[w.messages.length - 1];
  if (!last) return loadTail(roomId);
  const page = await roomsApi.messages(roomId, { after: last.seq, limit: 100 });
  if (page.has_more_after) return loadTail(roomId); // too far behind — start over at the tail
  for (const m of page.messages) useRoomsStore.getState().upsertMessage(m);
}

// ---- picture and file links ------------------------------------------
// A message's pictures and files are reached by links that stop working
// about half a day after the message was loaded. A tab or the app left
// open longer than that gets fresh ones here, before (or when) they fail.

/** When a signed link stops working (ms), or null if it carries no date. */
export function linkExpiry(url: string | null | undefined): number | null {
  const m = url ? /[?&]exp=(\d+)/.exec(url) : null;
  return m ? Number(m[1]) * 1000 : null;
}

function linksOf(m: Message): (string | null | undefined)[] {
  const preview = (m.meta as { preview?: { image_url?: string } } | null | undefined)?.preview;
  return [...(m.attachments ?? []).map((a) => a.url), preview?.image_url];
}

/** Messages loaded in this room whose links run out within ``withinMs``. */
export function staleLinkSeqs(roomId: string, withinMs: number, now = Date.now()): number[] {
  const w = useRoomsStore.getState().windows[roomId];
  if (!w) return [];
  return w.messages
    .filter((m) => linksOf(m).some((u) => {
      const exp = linkExpiry(u);
      return exp !== null && exp - now < withinMs;
    }))
    .map((m) => m.seq);
}

/** Fresh links for this room's loaded messages whose links have run out
 *  (or are about to). Changes nothing else about them. */
export function refreshLinks(roomId: string, withinMs = 30 * 60_000) {
  return once(`links:${roomId}`, async () => {
    // A long history comes in pages: a few requests at most per go.
    for (let i = 0; i < 6; i++) {
      const stale = staleLinkSeqs(roomId, withinMs);
      if (!stale.length) return;
      const page = await roomsApi.messages(roomId, { around: stale[0], limit: 200 });
      const store = useRoomsStore.getState();
      let moved = false;
      for (const fresh of page.messages) {
        store.patchMessage(roomId, fresh.id, (m) => {
          moved = true;
          return { ...m, attachments: fresh.attachments, meta: fresh.meta };
        });
      }
      if (!moved || !page.messages.some((m) => m.seq === stale[0])) return;
    }
  });
}

/** A picture failed to load: if its link has run out, get fresh ones for
 *  the room it's in. True when that's what it was. */
export function linkFailed(url: string): boolean {
  const exp = linkExpiry(url);
  if (exp === null || exp > Date.now()) return false;
  for (const [roomId, w] of Object.entries(useRoomsStore.getState().windows)) {
    if (w.messages.some((m) => linksOf(m).includes(url))) {
      void refreshLinks(roomId).catch(() => undefined);
      return true;
    }
  }
  return false;
}

export function lastLoadedSeq(roomId: string): number {
  const w = useRoomsStore.getState().windows[roomId];
  return w?.messages[w.messages.length - 1]?.seq ?? 0;
}

export function isOwn(m: Message, meId: string | undefined) {
  return !!meId && m.author_id === meId && m.kind === "user";
}
