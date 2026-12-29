// How often a login is used on this device, for "Often used". It stays on the device, sealed
// (CRYPTO_SPEC.md section 16): a count that synced would show the server when something's used.
import type { Item } from "./model";

/** Per item: a count that halves every four weeks, and when it was last brought up to date. */
export type Uses = Record<string, [number, number]>;

const HALF = 28 * 86_400_000;
const MOST = 500;

const worth = (u: [number, number] | undefined, now: number): number => (u ? u[0] * 2 ** (-(now - u[1]) / HALF) : 0);

export function used(uses: Uses, id: string, now = Date.now()): Uses {
  const next: Uses = { ...uses, [id]: [Math.round((worth(uses[id], now) + 1) * 1000) / 1000, now] };
  const ids = Object.keys(next);
  if (ids.length <= MOST) return next;
  const keep = ids.sort((a, b) => worth(next[b], now) - worth(next[a], now)).slice(0, MOST);
  return Object.fromEntries(keep.map((k) => [k, next[k]]));
}

/** An item went on under another id (it was shared, or taken back). */
export function movedUses(uses: Uses, from: string, to: string): Uses {
  if (!uses[from]) return uses;
  const { [from]: was, ...rest } = uses;
  return { ...rest, [to]: was };
}

/** What stands on top: everything kept there on purpose, then what's used most. Used once is
 *  not often. */
export function oftenUsed(items: Item[], uses: Uses, most = 6, now = Date.now()): Item[] {
  const kept = items.filter((i) => i.body.favorite);
  const rest = items
    .filter((i) => !i.body.favorite && worth(uses[i.id], now) >= 1.5)
    .sort((a, b) => worth(uses[b.id], now) - worth(uses[a.id], now))
    .slice(0, Math.max(0, most - kept.length));
  return [...kept, ...rest];
}

/** For the order of what a search finds. */
export const useWorth = (uses: Uses, id: string, now = Date.now()): number => worth(uses[id], now);
