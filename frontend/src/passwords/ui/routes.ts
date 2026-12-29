// The four places, and where every older address leads. Addresses are in notifications, in the
// Windows app and in people's bookmarks, so none of them may end up nowhere.
import type { Chip } from "../core/show";

export type Place = "vault" | "check" | "family" | "settings";
export type Filter = { chip: Chip; folderId?: string; tag?: string; vaultId?: string; archived?: boolean };
export type Where = { place: Place; /** A page within it. */ page: string; arg: string; item: string | null; filter: Filter | null };

const CHIPS: Record<string, Chip> = { "": "all", all: "all", vault: "all", favorites: "all", logins: "all", codes: "codes", cards: "cards", identities: "cards", documents: "cards", notes: "other", other: "other" };
const CHECK: Record<string, string> = { "check-up": "", security: "", duplicates: "duplicates", stray: "stray", accounts: "accounts", leaks: "leaks", expiring: "expiring", better: "better" };
/** Tools and pages under Settings that had an address of their own. */
const SETTINGS = new Set(["generator", "aliases", "sends", "bookmarks", "browser-sync", "trash", "devices", "activity", "transfer"]);

export function whereIs(route: string): Where {
  const at = route.indexOf("/");
  const head = at < 0 ? route : route.slice(0, at);
  let arg = at < 0 ? "" : route.slice(at + 1);
  try {
    arg = decodeURIComponent(arg);
  } catch {
    /* a tag with a stray % in it */
  }
  const w = (place: Place, page = "", more: Partial<Where> = {}): Where => ({ place, page, arg: "", item: null, filter: null, ...more });
  if (head === "item" && arg) return w("vault", "", { item: arg });
  if (head === "folder" && arg) return w("vault", "", { filter: { chip: "all", folderId: arg } });
  if (head === "tag" && arg) return w("vault", "", { filter: { chip: "all", tag: arg } });
  if (head === "vault" && arg) return w("vault", "", { filter: { chip: "all", vaultId: arg } });
  if (head === "archive") return w("vault", "", { filter: { chip: "all", archived: true } });
  if (head in CHECK) return w("check", arg || CHECK[head]);
  if (head === "family" || head === "shared") return w("family", arg.startsWith("vault/") ? "vault" : arg, { arg: arg.startsWith("vault/") ? arg.slice(6) : "" });
  if (head === "settings") return w("settings", arg);
  if (SETTINGS.has(head)) return w("settings", head);
  return w("vault", "", { filter: { chip: CHIPS[head] ?? "all" } });
}

export const PLACE_ROUTE: Record<Place, string> = { vault: "all", check: "check-up", family: "family", settings: "settings" };

export const routeFromHash = (): string => location.hash.replace(/^#\/?/, "") || "all";
