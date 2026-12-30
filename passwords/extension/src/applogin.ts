// A booking the desktop app makes has a browser of its own, which this extension is not in. When a
// site there wants a sign-in, the app asks here, through the hidden page (bridge.html) and no
// other way: first which logins fit the page, and then for one of them, which it puts into the
// page itself. So the vault stays out of that browser, and all of its rules stay here: which site
// a login is for, that it only goes over https, and which logins want the person first.
import { type Candidate, isPrimary } from "../../../frontend/src/passwords/core/match";
import type { Item } from "../../../frontend/src/passwords/core/model";

export type AppLoginRequest =
  /** `local`: a debug build of the app, for its tests with pages of this computer. */
  | { t: "appLogins"; url: string; local?: boolean }
  | { t: "appLogin"; url: string; itemId: string; what: "login" | "code"; local?: boolean };

export interface AppLoginRow {
  id: string;
  title: string;
  name: string;
  /** The person has to be there for this one: it asks for the vault password each time, it may
   *  be used but not seen, or it was never confirmed. */
  guarded: boolean;
}

export interface AppLoginDeps {
  /** There is a vault here at all. Without one there is nothing to unlock either. */
  connected: boolean;
  unlocked: boolean;
  /** The vault's own matching. */
  matches(url: string): Candidate[];
  canReveal(item: Item): boolean;
  code(item: Item): Promise<string | null>;
  unconfirmed: string;
}

/** May a login be put into a page at this address at all? */
export function mayFillAt(url: string, local = false): boolean {
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    return u.protocol === "https:" || (local && u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost"));
  } catch {
    return false;
  }
}

const guarded = (item: Item, d: AppLoginDeps) => !!item.body.reprompt || !d.canReveal(item) || !!item.body.tags?.includes(d.unconfirmed);

export async function answerAppLogin(m: AppLoginRequest, d: AppLoginDeps): Promise<unknown> {
  if (!d.connected) return { locked: false, logins: [], login: null };
  if (!d.unlocked) return { locked: true, logins: [] };
  // Only those saved for this very site. "Other logins for…" are for a person to choose.
  const fits = mayFillAt(m.url, m.local === true) ? d.matches(m.url).filter((c) => isPrimary(c.kind) && !c.downgrade && !!c.item.body.password) : [];
  if (m.t === "appLogins") {
    const logins: AppLoginRow[] = fits.slice(0, 12).map(({ item }) => ({ id: item.id, title: item.body.title, name: item.body.username ?? "", guarded: guarded(item, d) }));
    return { locked: false, logins };
  }
  // Looked at again: the page, or the vault, may have changed since it was offered.
  const item = fits.find((c) => c.item.id === m.itemId)?.item;
  if (!item || guarded(item, d)) return { locked: false, login: null };
  if (m.what === "code") return { locked: false, code: await d.code(item) };
  return { locked: false, login: { username: item.body.username ?? "", password: item.body.password, code: !!item.body.totp?.secret } };
}
