/**
 * One person's chats of several apps, read as one. Each room keeps its own run
 * of messages in the store; this lays them in one line by time, and pages
 * whichever of them ends first. With one room it is that room's own run.
 */
import { roomsApi, type Message } from "@/api/rooms";

import { loadAround, loadNewer, loadOlder, loadTail, refreshTail } from "./cache";
import { useRoomsStore, type RoomWindow } from "./store";

const when = (m: Message) => Date.parse(m.created_at);
const first = (w: RoomWindow) => w.messages[0];
const last = (w: RoomWindow) => w.messages[w.messages.length - 1];

/** From where, and up to where, all of them are here without a gap. */
function reach(ws: RoomWindow[]): [number, number] {
  const from = Math.max(-Infinity, ...ws.filter((w) => w.hasMoreBefore && first(w)).map((w) => when(first(w))));
  const to = Math.min(Infinity, ...ws.filter((w) => w.hasMoreAfter && last(w)).map((w) => when(last(w))));
  return [from, to];
}

/** Undefined until every one of them is there. */
export function lay(ws: (RoomWindow | undefined)[]): RoomWindow | undefined {
  if (ws.length === 1) return ws[0];
  const all = ws.filter((w): w is RoomWindow => !!w);
  if (all.length < ws.length) return undefined;
  const [from, to] = reach(all);
  const lines = all.map((w) => w.messages.filter((m) => when(m) >= from && when(m) <= to));
  const at = lines.map(() => 0);
  const messages: Message[] = [];
  for (let n = lines.reduce((a, l) => a + l.length, 0); n > 0; n--) {
    let next = -1;
    for (let i = 0; i < lines.length; i++) if (at[i] < lines[i].length && (next < 0 || when(lines[i][at[i]]) < when(lines[next][at[next]]))) next = i;
    messages.push(lines[next][at[next]++]);
  }
  return { messages, hasMoreBefore: all.some((w) => w.hasMoreBefore), hasMoreAfter: all.some((w) => w.hasMoreAfter), version: all.reduce((a, w) => a + w.version, 0) };
}

const windowsOf = (ids: string[]) => {
  const { windows } = useRoomsStore.getState();
  return ids.map((id) => ({ id, w: windows[id] })).filter((x): x is { id: string; w: RoomWindow } => !!x.w);
};
export const laid = (ids: string[]) => lay(ids.map((id) => useRoomsStore.getState().windows[id]));

export const openTail = (ids: string[]) => Promise.all(ids.map((id) => (useRoomsStore.getState().windows[id] ? refreshTail(id) : loadTail(id))));
export const toTail = (ids: string[]) => Promise.all(ids.map(loadTail));

/** Further back in the one that begins latest: that is what holds the rest up. */
export async function older(ids: string[]): Promise<void> {
  const more = windowsOf(ids).filter(({ w }) => w.hasMoreBefore && first(w));
  if (more.length) await loadOlder(more.reduce((a, x) => (when(first(x.w)) > when(first(a.w)) ? x : a)).id);
}

export async function newer(ids: string[]): Promise<void> {
  const more = windowsOf(ids).filter(({ w }) => w.hasMoreAfter && last(w));
  if (more.length) await loadNewer(more.reduce((a, x) => (when(last(x.w)) < when(last(a.w)) ? x : a)).id);
}

/** Around one message, and the others around that moment. */
export async function around(ids: string[], roomId: string, seq: number): Promise<void> {
  await loadAround(roomId, seq);
  const rest = ids.filter((id) => id !== roomId);
  const w = useRoomsStore.getState().windows[roomId];
  const hit = w?.messages.find((m) => m.seq >= seq) ?? (w && last(w));
  if (!rest.length) return;
  await Promise.all(
    rest.map(async (id) => {
      if (!hit) return loadTail(id);
      const page = await roomsApi.messages(id, { near: hit.created_at });
      useRoomsStore.getState().setWindow(id, { messages: page.messages, hasMoreBefore: page.has_more_before, hasMoreAfter: page.has_more_after });
    }),
  );
}
