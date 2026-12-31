/**
 * What a group has besides its chat: topics to write in and voice rooms to
 * talk in, listed at its side. The reckoning; the page is
 * ``components/Places.tsx``.
 */
import type { Room } from "@/api/rooms";

/** A place put one step up or down among its own kind: the new numbers, for
 *  those that change. (Two may have had the same number: then the order they
 *  stand in counts.) */
export function movePlace(rooms: Pick<Room, "id" | "position">[], id: string, step: -1 | 1): { id: string; position: number }[] {
  const at = rooms.findIndex((r) => r.id === id);
  const to = at + step;
  if (at < 0 || to < 0 || to >= rooms.length) return [];
  const order = [...rooms];
  [order[at], order[to]] = [order[to], order[at]];
  // From the first one's number on, one apart. The group's own chat stays first.
  const from = Math.max(1, Math.min(...rooms.map((r) => r.position)));
  return order.map((r, i) => ({ id: r.id, position: from + i })).filter((n) => rooms.find((r) => r.id === n.id)!.position !== n.position);
}

/** "4 in Lounge": where most of the group is talking right now, and the rest
 *  of it after that. Null when nobody is. */
export function talkingWords(rooms: Pick<Room, "id" | "name">[], inThem: Record<string, readonly unknown[] | undefined>): string | null {
  const on = rooms.map((r) => ({ name: r.name, n: inThem[r.id]?.length ?? 0 })).filter((r) => r.n > 0);
  if (!on.length) return null;
  return on
    .sort((a, b) => b.n - a.n)
    .map((r) => `${r.n} in ${r.name}`)
    .join(", ");
}

/** How many tiles stand beside each other on a phone. */
export const tilesAcross = (n: number): 1 | 2 => (n < 3 ? 1 : 2);
