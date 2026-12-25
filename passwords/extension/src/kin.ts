// The browser of the desktop app can have profiles (Personal, Work), and each has a copy of this
// extension. They are one vault (DECISIONS D160 to D163): this is what goes between them, by way of
// the app, and which of the vaults inside it a profile offers.
import type { Item } from "../../../frontend/src/passwords/core/model";
import type { Kin } from "../../../frontend/src/passwords/core/kin";
import type { LocalStore } from "../../../frontend/src/passwords/core/store";
import type { VaultClient } from "../../../frontend/src/passwords/core/vault";
import { APP_BUILD, type LockChoice } from "./rpc";
import { toApp } from "./toapp";

/** `offers`: the vaults whose logins are offered here, or all. `saves`: where new ones go, or the
 *  person's own. `many`: there are profiles. `first`: this is the one there always was. */
export type Scope = { offers: string[] | null; saves: string | null; many: boolean; first: boolean };

/** What another copy is given: this device, and the open vault if it's open here. */
export type Given = Kin & { unlock: string | null; lock: LockChoice; fill: FillChoice; hello: boolean };

/** Filling as a page opens, and at home over plain http too (D153, D154). One choice for the device. */
export type FillChoice = { on: boolean; home: boolean };

export type News =
  /** Connected, or unlocked, here: come and ask for it. */
  | { what: "open" }
  /** `kept`: with "Never" the first one has it on disk, and must hear of this. */
  | { what: "locked"; kept: boolean }
  /** In use, so an idle copy's timer waits. */
  | { what: "used" }
  /** When it locks, or what fills by itself. The app starts the first one for this. */
  | { what: "choice"; choice?: LockChoice; fill?: FillChoice }
  | { what: "hello"; on: boolean }
  | { what: "forgot" };

const SCOPE = "vault_scope";
const ALL: Scope = { offers: null, saves: null, many: false, first: true };
let scope: Scope = ALL;

export const scoped = (): Scope => scope;

/** Kept, so a worker that starts again, or the next start of the app, doesn't offer too much first. */
export async function readScope(store: LocalStore): Promise<void> {
  if (APP_BUILD) scope = validScope(await store.getMeta(SCOPE));
}

export async function setScope(store: LocalStore, to: unknown): Promise<void> {
  scope = validScope(to);
  await store.setMeta(SCOPE, scope);
}

export function validScope(s: unknown): Scope {
  const v = (s ?? {}) as Partial<Scope>;
  return {
    offers: Array.isArray(v.offers) ? v.offers.filter((x) => typeof x === "string") : null,
    saves: typeof v.saves === "string" ? v.saves : null,
    many: v.many === true,
    first: v.first !== false,
  };
}

/** What may be offered in this profile. Searching the vault still finds everything. */
export function offered(items: Item[]): Item[] {
  const { offers } = scope;
  return offers ? items.filter((i) => offers.includes(i.vaultId)) : items;
}

/** Where a new login goes. A vault that's gone, away for travel or only to read isn't used. */
export async function saveTo(client: VaultClient): Promise<string> {
  const want = scope.saves;
  const v = want ? (await client.vaults()).find((x) => x.id === want) : undefined;
  return v && !v.hidden && (v.role === "manage" || v.role === "edit") ? v.id : client.personalVaultId();
}

/** Where this profile's bookmarks are. Never in a vault someone else has: they could plant some. */
export async function marksIn(client: VaultClient): Promise<string> {
  const want = scope.saves;
  return want && (await saveTo(client)) === want && (await client.onlyMine(want)) ? want : client.personalVaultId();
}

let lastUsed = 0;
/** Tells the other copies. Never what the secret is, only that there's something to ask for. */
export function kinSay(news: News): void {
  if (!APP_BUILD || !scope.many) return;
  if (news.what === "used") {
    if (Date.now() - lastUsed < 20_000) return;
    lastUsed = Date.now();
  }
  void toApp({ t: "app:kin-news", news }).catch(() => undefined);
}

/** Asks what this profile offers, and for the vault of a copy that has it. */
export const askKin = (from?: number) => toApp<{ scope: unknown; kin: Given | null }>({ t: "app:kin", ...(from === undefined ? {} : { from }) });
