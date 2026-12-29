// How a person likes their vault to look, kept in it as an ordinary encrypted item, so it goes
// along to their other devices (D194).
import { type Item, type ItemBody, newBody } from "./model";

/** The prefs item's title: one per personal vault. */
export const LOOK = "look";
export type Layout = "list" | "wallet";
export type Look = { layout: Layout };
export const DEFAULT_LOOK: Look = { layout: "list" };

export function readLook(items: Item[], personalVaultId: string | null): { item: Item | null; look: Look } {
  // Only their own vault's: someone sharing with them doesn't get to choose.
  const item = personalVaultId ? (items.find((i) => !i.deleted && i.vaultId === personalVaultId && i.body.kind === "prefs" && i.body.title === LOOK) ?? null) : null;
  const layout = (item?.body.prefs as { layout?: unknown } | undefined)?.layout;
  return { item, look: { layout: layout === "wallet" ? "wallet" : "list" } };
}

/** The body to save, keeping anything else a newer client put in the item. */
export function lookBody(prev: ItemBody | null, look: Partial<Look>): ItemBody {
  const base = prev ?? newBody("prefs", LOOK);
  return { ...base, prefs: { ...((base.prefs as Record<string, unknown>) ?? {}), ...look } };
}
