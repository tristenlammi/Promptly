// Passkeys, background side. All trust decisions are here and in the content script:
// the page's world only carries messages. A separate window asks the person, so a page
// can't cover it, and the private key is used only here.
import { b64u } from "../../../frontend/src/passwords/core/bytes";
import { type Item, type Passkey, newBody } from "../../../frontend/src/passwords/core/model";
import { broughtOver, getAssertion, makeCredential, otherWay, rpIdAllowed, siteCredentialId, usablePasskeys } from "../../../frontend/src/passwords/core/passkey";
import { checkPasskeyPin, clearPinTries, makePinVerifier, type MetaStore, passkeyPinOf, PIN_TRIES, pinProblem, pinTries, savePasskeyPin } from "../../../frontend/src/passwords/core/passkeypin";
import type { VaultClient } from "../../../frontend/src/passwords/core/vault";
import { offered, saveTo } from "./kin";
import { APP_BUILD, ext } from "./rpc";
import { toApp } from "./toapp";

type Req = {
  id: string;
  tabId?: number;
  op: "get" | "create";
  origin: string;
  topOrigin?: string;
  crossOrigin: boolean;
  options: Record<string, unknown>;
  windowId?: number;
  /** When the master password was typed in this request's own window (D139): the one proof. */
  provedAt?: number;
  /** The frame it's for. Gone if that frame loads something else. */
  frameId?: number;
  /** When it was asked. */
  at?: number;
  /** The page's own number for it, to call it off by. */
  pageId?: number;
  /** Answering an offer: that offer has to still be there when it comes to signing. */
  offerKey?: string;
  resolve: (r: Record<string, unknown>) => void;
};

const pending = new Map<string, Req>();

/** Passkeys just used, by id. A site asking for the same one again straight away has usually
 *  refused it, so the window then offers to sign the other way (passkey.ts, otherWay). */
const justUsed = new Map<string, number>();
const JUST_USED_MS = 5 * 60_000;
function wasJustUsed(p: Passkey): boolean {
  return broughtOver(p) && Date.now() - (justUsed.get(p.credentialId) ?? 0) < JUST_USED_MS;
}

/** A press this long after the last is someone trying again, not a page asking three times at once. */
export const REPLACE_AFTER_MS = 1500;

/** Ends a request that's still waiting, and closes its window. */
function drop(r: Req) {
  pending.delete(r.id);
  r.resolve(fail("NotAllowedError", "The request wasn't allowed."));
  closePrompt(r);
}

/** Takes away what asks. In the desktop app it's a sheet over the page, and not a window. */
function closePrompt(r: Req) {
  if (APP_BUILD) void toApp({ t: "app:passkey-done", id: r.id }).catch(() => undefined);
  else if (r.windowId !== undefined) ext.windows.remove(r.windowId).catch(() => undefined);
}

/** The last window a page opened with no click behind it, per tab. */
const lastNoClick = new Map<number, number>();
const NO_CLICK_EVERY_MS = 30_000;

/** A request a person can answer from the toolbar or the menu. Kept in session storage, since the
 *  worker can go at any time and the page will still be waiting. Holds nothing secret. */
type Offer = { key: string; tabId: number; frameId: number; documentId?: string; pageDocument: string; pageId: number; origin: string; topOrigin?: string; crossOrigin: boolean; options: Record<string, unknown>; rp: string };
const OFFERS_PER_TAB = 4;
const OFFERS_IN_ALL = 64;

/** A page writes these, and they're kept in the same storage as the unlock secret, so only what's
 *  needed goes in, at a size that can't crowd anything out. */
function cleanOfferOptions(raw: unknown): Record<string, unknown> | null {
  const o = raw as { rpId?: unknown; challenge?: unknown; allow?: unknown; userVerification?: unknown } | null;
  if (!o || typeof o !== "object") return null;
  if (typeof o.challenge !== "string" || !o.challenge || o.challenge.length > 1024) return null;
  if (o.rpId !== undefined && (typeof o.rpId !== "string" || o.rpId.length > 253)) return null;
  if (!Array.isArray(o.allow) || o.allow.length > 64) return null;
  const allow: { id: string }[] = [];
  for (const a of o.allow as { id?: unknown }[]) {
    if (!a || typeof a.id !== "string" || !a.id || a.id.length > 1024) return null;
    allow.push({ id: a.id });
  }
  const userVerification = o.userVerification === "required" || o.userVerification === "discouraged" ? o.userVerification : "preferred";
  return { ...(o.rpId ? { rpId: o.rpId } : {}), challenge: o.challenge, allow, userVerification };
}
let offerQueue: Promise<unknown> = Promise.resolve();

const readOffers = async () => ((await ext.storage.session.get("pkOffers")).pkOffers as Offer[] | undefined) ?? [];

/** Which site a tab's page last asked for a passkey for, per tab, until it navigates. The request
 *  itself may be long gone, since a browser can refuse one at once, and it's what explains why a
 *  saved passkey wasn't used. */
type Asked = { rp: string; allow: { id: string }[]; at: number };
const ASKED_TABS = 32;
const readAsked = async () => ((await ext.storage.session.get("pkAsked")).pkAsked as Record<string, Asked> | undefined) ?? {};
function changeAsked(change: (now: Record<string, Asked>) => void): Promise<void> {
  const next = offerQueue.then(async () => {
    const now = await readAsked();
    change(now);
    await ext.storage.session.set({ pkAsked: now });
  });
  offerQueue = next.catch(() => undefined);
  return next;
}
/** One change at a time: a page can make several requests at once. */
function changeOffers(change: (now: Offer[]) => Offer[]): Promise<void> {
  const next = offerQueue.then(async () => {
    await ext.storage.session.set({ pkOffers: change(await readOffers()) });
  });
  offerQueue = next.catch(() => undefined);
  return next;
}

/** What can be offered on this tab now. Worked out at the time, so unlocking or a sync counts. */
export async function offerRows(tabId: number, c: VaultClient | null, frameId?: number) {
  if (!c?.unlocked) return [];
  const seen = new Set<string>();
  const rows: { key: string; credentialId: string; title: string; userName: string; rpId: string; origin: string }[] = [];
  for (const o of (await readOffers()).filter((x) => x.tabId === tabId && (frameId === undefined || x.frameId === frameId)).reverse()) {
    for (const u of usablePasskeys(allPasskeys(c), o.rp, (o.options.allow as { id: string }[]).map((x) => x.id))) {
      if (seen.has(u.passkey.credentialId)) continue;
      seen.add(u.passkey.credentialId);
      rows.push({ key: o.key, credentialId: u.passkey.credentialId, title: u.title, userName: u.passkey.userName, rpId: o.rp, origin: o.origin });
    }
  }
  return rows;
}

/** Opens the same window as any other sign-in, for this one passkey, and gives the page the
 *  answer if there is one. The request stays open if they cancel, as the browser's still is. */
export async function useOffer(tabId: number, key: string, credentialId: string) {
  const offer = (await readOffers()).find((o) => o.tabId === tabId && o.key === key);
  if (!offer) return { ok: false, reason: "gone" };
  if ([...pending.values()].some((r) => r.tabId === tabId)) return { ok: false, reason: "busy" };
  const id = b64u(crypto.getRandomValues(new Uint8Array(16)));
  const req: Req = {
    id,
    tabId,
    op: "get",
    origin: offer.origin,
    crossOrigin: offer.crossOrigin,
    topOrigin: offer.topOrigin,
    frameId: offer.frameId,
    offerKey: key,
    options: { ...offer.options, _rp: offer.rp, _only: credentialId },
    resolve: (r) => {
      if (!r.ok) return;
      void changeOffers((now) => now.filter((o) => o.key !== key));
      ext.tabs.sendMessage(tabId, { t: "pkOfferResult", id: offer.pageId, document: offer.pageDocument, origin: offer.origin, result: r.result }, { frameId: offer.frameId, ...(offer.documentId ? { documentId: offer.documentId } : {}) }).catch(() => undefined);
    },
  };
  pending.set(id, req);
  req.windowId = await openPrompt(id);
  return { ok: true };
}

// A page that's gone can't be answered.
ext.webNavigation?.onCommitted?.addListener(({ tabId, frameId }) => {
  void changeOffers((now) => now.filter((o) => !(o.tabId === tabId && (frameId === 0 || o.frameId === frameId))));
  if (frameId === 0) void changeAsked((now) => void delete now[tabId]);
  // Nor can a window that names the page that's just gone be left open to be approved.
  for (const r of pending.values()) {
    if (r.tabId !== tabId || (frameId !== 0 && r.frameId !== frameId)) continue;
    drop(r);
  }
});
ext.tabs?.onRemoved?.addListener((tabId) => {
  void changeOffers((now) => now.filter((o) => o.tabId !== tabId));
  void changeAsked((now) => void delete now[tabId]);
});

function allPasskeys(client: VaultClient): { itemId: string; passkey: Passkey; title: string }[] {
  const out: { itemId: string; passkey: Passkey; title: string }[] = [];
  for (const i of offered(client.allItems())) for (const p of i.body.passkeys ?? []) out.push({ itemId: i.id, passkey: p, title: i.body.title });
  return out;
}

function fail(name: string, message: string) {
  return { ok: false, name, message };
}

async function openPrompt(id: string): Promise<number | undefined> {
  if (APP_BUILD) {
    const req = pending.get(id);
    // A page nobody's looking at can't ask for anything.
    const shown = req && (await toApp<boolean>({ t: "app:passkey", id, origin: req.crossOrigin && req.topOrigin ? req.topOrigin : req.origin }).catch(() => false));
    if (req && !shown) drop(req);
    return undefined;
  }
  const win = await ext.windows.create({ url: ext.runtime.getURL(`passkey.html?id=${id}`), type: "popup", width: 420, height: 440, focused: true });
  return win?.id;
}

ext.windows?.onRemoved?.addListener((windowId) => {
  for (const r of pending.values()) {
    if (r.windowId === windowId) {
      pending.delete(r.id);
      r.resolve(fail("NotAllowedError", "The request wasn't allowed."));
    }
  }
});

ext.tabs?.onRemoved?.addListener((tabId) => {
  for (const r of pending.values()) {
    if (r.tabId === tabId) {
      drop(r);
    }
  }
});

function loginFor(client: VaultClient, rpId: string, userName: string): Item | undefined {
  return offered(client.allItems()).find((i) => i.body.kind === "login" && (i.body.urls ?? []).some((u) => {
    try {
      const h = new URL(u.url.includes("://") ? u.url : `https://${u.url}`).hostname;
      return h === rpId || h.endsWith(`.${rpId}`);
    } catch {
      return false;
    }
  }) && (!i.body.username || !userName || i.body.username === userName));
}

/** Where wrong passkey PINs are counted (the extension's own IndexedDB, which no page and no
 *  content script can reach), and what five of them do: lock the vault. */
export type PinGuard = { store: MetaStore; lockOut: () => Promise<void>; unlock?: (password: string) => Promise<unknown>; hello?: HelloGuard };

/** The desktop app: Windows asks the person, with a face, a finger or this computer's PIN. */
export type HelloGuard = {
  /** Windows can ask, and whether the vault may be opened that way. */
  state: () => Promise<{ available: boolean; unlocks: boolean }>;
  /** True if it's them. */
  verify: (message: string) => Promise<boolean>;
  /** Opens the vault. False if they said no. */
  unlock: () => Promise<boolean>;
};

/** How long a master password typed in the passkey window stands in for the PIN (D139). */
export const PROOF_MS = 60_000;

export async function handlePasskey(
  msg: { t: string; [k: string]: unknown },
  sender: chrome.runtime.MessageSender,
  client: () => VaultClient | null,
  isThePerson: (c: VaultClient, typed: string) => Promise<boolean>,
  offersChanged: (tabId: number, url?: string) => void = () => undefined,
  guard?: PinGuard,
): Promise<unknown> {
  const isPrompt = !!sender.url && sender.url.startsWith(ext.runtime.getURL("passkey.html"));

  // From the toolbar panel only: a content script's sender is the web page it's in.
  if (msg.t === "pkOffers" || msg.t === "pkUseOffer") {
    if (!sender.url?.startsWith(ext.runtime.getURL("popup.html"))) return null;
    const tabId = msg.tabId as number;
    const c = client();
    if (msg.t === "pkUseOffer") return c?.unlocked ? useOffer(tabId, msg.key as string, msg.credentialId as string) : { ok: false, reason: "locked" };
    const offers = await offerRows(tabId, c);
    let saved: string | null = null;
    // The page asked, and what's here isn't on its list.
    let asked: string | null = null;
    if (!offers.length && c?.unlocked) {
      // Only if nothing here would have answered it. A request that ended some other way, called
      // off or refused by the browser, says nothing about whether the passkey's on the site's list.
      const last = (await readAsked())[tabId];
      if (last && !usablePasskeys(allPasskeys(c), last.rp, last.allow.map((x) => x.id)).length) asked = last.rp;
      // Saved for this site, and the site isn't asking. Otherwise it just looks broken.
      const tab = await ext.tabs.get(tabId).catch(() => null);
      let origin = "";
      try {
        origin = new URL(tab?.url ?? "").origin;
      } catch {
        /* not a page with an address */
      }
      if (origin && origin !== "null") saved = allPasskeys(c).find((p) => rpIdAllowed(p.passkey.rpId, origin))?.passkey.rpId ?? null;
    }
    return { offers, saved, asked };
  }

  if (msg.t === "pkOffer" || msg.t === "pkOfferGone") {
    if (isPrompt || !sender.tab?.id || sender.frameId === undefined || !sender.url) return null;
    const tabId = sender.tab.id;
    const frameId = sender.frameId;
    const pageId = msg.id as number;
    if (typeof pageId !== "number") return null;
    if (msg.t === "pkOfferGone") {
      await changeOffers((now) => now.filter((o) => !(o.tabId === tabId && o.frameId === frameId && o.pageId === pageId)));
      offersChanged(tabId, sender.tab.url);
      return { ok: true };
    }
    const u = new URL(sender.url);
    const origin = (sender as { origin?: string }).origin ?? u.origin;
    const options = cleanOfferOptions(msg.options);
    if (origin === "null" || !options || typeof msg.document !== "string" || msg.document.length > 64) return null;
    const rp = (options.rpId as string) ?? u.hostname;
    // A page can only ever offer itself. Another site's passkeys are never on the table.
    if (typeof rp !== "string" || !rpIdAllowed(rp, origin)) return null;
    const crossOrigin = msg.crossOrigin === true;
    const offer: Offer = { key: b64u(crypto.getRandomValues(new Uint8Array(16))), tabId, frameId, documentId: (sender as { documentId?: string }).documentId, pageDocument: msg.document, pageId, origin, crossOrigin, topOrigin: crossOrigin ? (msg.topOrigin as string | undefined) : undefined, options, rp };
    await changeOffers((now) => {
      const others = now.filter((o) => o.tabId !== tabId);
      const here = now.filter((o) => o.tabId === tabId && !(o.frameId === frameId && o.pageId === pageId));
      return [...others, ...[...here, offer].slice(-OFFERS_PER_TAB)].slice(-OFFERS_IN_ALL);
    });
    await changeAsked((now) => {
      // Checked above to be this page's own, and capped like the offers it came with.
      now[tabId] = { rp, allow: options.allow as { id: string }[], at: Date.now() };
      const tabs = Object.keys(now);
      if (tabs.length > ASKED_TABS) for (const old of tabs.sort((a, b) => now[a].at - now[b].at).slice(0, tabs.length - ASKED_TABS)) delete now[old];
    });
    offersChanged(tabId, sender.tab.url);
    return { ok: true };
  }

  if (msg.t === "pkCancel") {
    if (isPrompt || !sender.tab?.id) return null;
    for (const r of [...pending.values()]) if (r.tabId === sender.tab.id && r.frameId === sender.frameId && r.pageId !== undefined && r.pageId === msg.id) drop(r);
    return { ok: true };
  }

  if (msg.t === "pkRequest") {
    // A content script speaks for its frame. The origin comes from the browser's record
    // of the sender, not from anything the message says.
    if (isPrompt || !sender.tab || !sender.url) return fail("NotAllowedError", "Not allowed.");
    const u = new URL(sender.url);
    const origin = (sender as { origin?: string }).origin ?? u.origin;
    // Nothing to offer a document with an opaque origin. The browser refuses it too.
    if (origin === "null") return { ok: false, native: true };
    const op = msg.op as "get" | "create";
    const options = msg.options as Record<string, unknown>;
    const rp = op === "create" ? ((options.rp as { id?: string }).id ?? u.hostname) : ((options.rpId as string) ?? u.hostname);
    if (!rpIdAllowed(rp, origin)) return fail("SecurityError", "This site isn't allowed to use that RP ID.");
    const crossOrigin = msg.crossOrigin === true;
    const c = client();
    if (op === "create") {
      const algs = options.algs as number[];
      if (!algs.includes(-7)) return { ok: false, native: true };
      if (options.attachment === "cross-platform") return { ok: false, native: true };
      // A known excluded id is only answered after the prompt, as a person answered it. An
      // instant error would tell a page, silently, which passkeys this vault holds.
    } else {
      const usable = c?.unlocked ? usablePasskeys(allPasskeys(c), rp, (options.allow as { id: string }[]).map((x) => x.id)) : null;
      // Nothing of ours to offer: go straight to the browser's own. Registering it lets the panel
      // say so, rather than leaving someone to wonder why their passkey wasn't used.
      if (usable && !usable.length) return { ok: false, native: true, offer: true };
      // With no click behind it, a window takes more: a passkey for this very site, an unlocked
      // vault so we know that, the top page, and not too often. That way a page can't throw up
      // windows, and only a site this person already has a passkey for can ask at all. Anything
      // else is the browser's, with the offer in the panel.
      if (msg.noClick === true) {
        const now = Date.now();
        if (!usable?.length || sender.frameId !== 0 || now - (lastNoClick.get(sender.tab.id!) ?? 0) < NO_CLICK_EVERY_MS || [...pending.values()].some((r) => r.tabId === sender.tab!.id)) return { ok: false, native: true, offer: true };
        lastNoClick.set(sender.tab.id!, now);
      }
    }
    // One at a time from a tab: a page mustn't be able to bury someone in windows. Pressing the
    // site's button again takes the place of the window that was open, perhaps out of sight behind
    // this one. Several asked at once are still one window and the rest refused, and a frame
    // can't push aside what the page itself asked.
    const open = [...pending.values()].filter((r) => r.tabId === sender.tab!.id);
    const justNow = open.some((r) => Date.now() - (r.at ?? 0) < REPLACE_AFTER_MS);
    if (open.length && (justNow || msg.noClick === true || (sender.frameId !== 0 && open.some((r) => r.frameId !== sender.frameId)))) return fail("NotAllowedError", "Another request from this tab is waiting.");
    open.forEach(drop);
    const id = b64u(crypto.getRandomValues(new Uint8Array(16)));
    return new Promise((resolve) => {
      const req: Req = { id, tabId: sender.tab!.id, frameId: sender.frameId, pageId: typeof msg.id === "number" ? msg.id : undefined, at: Date.now(), op, origin, crossOrigin, topOrigin: crossOrigin ? (msg.topOrigin as string | undefined) : undefined, options: { ...options, _rp: rp }, resolve };
      pending.set(id, req);
      openPrompt(id).then((windowId) => {
        req.windowId = windowId;
      });
    });
  }

  // The desktop app: the sheet was closed without an answer.
  if (msg.t === "pkClosed") {
    const r = pending.get(msg.id as string);
    if (r && sender.url?.startsWith(ext.runtime.getURL("bridge.html"))) drop(r);
    return { ok: true };
  }

  if (!isPrompt) return null;
  const req = pending.get(msg.id as string);
  if (!req) return { gone: true };
  // The vault was locked and the person opens it here with the master password: that's the
  // proof for this one request, and no PIN is asked after it (D139). A wrong one throws.
  if (msg.t === "pkUnlock") {
    if (!guard?.unlock) throw new Error("Couldn't unlock");
    req.provedAt = undefined;
    await guard.unlock(typeof msg.password === "string" ? msg.password : "");
    req.provedAt = Date.now();
    return { unlocked: true };
  }
  // The same with Windows Hello: one answer to Windows both opens the vault and is the proof.
  if (msg.t === "pkHello") {
    if (!guard?.hello) throw new Error("Windows Hello isn't available here");
    const rp = req.options._rp as string;
    req.provedAt = undefined;
    const yes = client()?.unlocked ? await guard.hello.verify(req.op === "create" ? `Save a passkey for ${rp}` : `Sign in to ${rp} with your passkey`) : await guard.hello.unlock();
    // It can have been called off while Windows was asking.
    if (!pending.has(req.id)) return { gone: true };
    if (yes) req.provedAt = Date.now();
    return { yes };
  }

  const c = client();
  // A lock ends it: whatever opens the vault next has to be typed here to count.
  if (!c?.unlocked) req.provedAt = undefined;
  const proven = req.provedAt !== undefined && Date.now() - req.provedAt < PROOF_MS;

  if (msg.t === "pkPrompt") {
    const rp = req.options._rp as string;
    const hello = await guard?.hello?.state().catch(() => null);
    const base = { op: req.op, origin: req.origin, rpId: rp, unlocked: !!c?.unlocked, user: req.options.user, hello: !!hello && (c?.unlocked ? hello.available : hello.available && hello.unlocks) };
    if (!c?.unlocked) return { ...base, candidates: [] };
    // "choose" the first time, on any of this person's devices. Another device may have set one
    // that hasn't come down yet, so look again before asking for a new one.
    let pin = await passkeyPinOf(c);
    if (!pin) {
      await c.sync().catch(() => undefined);
      pin = await passkeyPinOf(c);
    }
    const tries = guard ? await pinTries(guard.store) : 0;
    Object.assign(base, { pin: proven ? "none" : pin ? "enter" : "choose", triesLeft: PIN_TRIES - tries });
    if (req.op === "get") {
      const only = req.options._only as string | undefined;
      const usable = usablePasskeys(allPasskeys(c), rp, (req.options.allow as { id: string }[]).map((x) => x.id)).filter((u) => !only || u.passkey.credentialId === only);
      return { ...base, candidates: usable.map((u) => ({ itemId: u.itemId, credentialId: u.passkey.credentialId, title: u.title, userName: u.passkey.userName, again: wasJustUsed(u.passkey) })) };
    }
    const exclude = (req.options.exclude as { id: string }[]).map((x) => x.id);
    const alreadySaved = allPasskeys(c).some((p) => p.passkey.rpId === rp && exclude.includes(siteCredentialId(p.passkey.credentialId)));
    return { ...base, candidates: [], alreadySaved, existing: loginFor(c, rp, (req.options.user as { name: string }).name)?.body.title };
  }

  if (msg.t !== "pkAnswer") return null;
  const action = msg.action as string;
  const finish = (r: Record<string, unknown>) => {
    pending.delete(req.id);
    req.resolve(r);
    closePrompt(req);
    return { done: true };
  };
  if (action === "cancel") return finish(fail("NotAllowedError", "The request wasn't allowed."));
  if (action === "native") return finish({ ok: false, native: true });
  if (!c?.unlocked) return { error: "locked" };

  // Telling a site it already has one makes nothing and signs nothing, so it needs no PIN.
  if (req.op === "create") {
    const o = req.options as { _rp: string; exclude: { id: string }[] };
    const excluded = o.exclude.map((x) => x.id);
    if (allPasskeys(c).some((p) => p.passkey.rpId === o._rp && excluded.includes(siteCredentialId(p.passkey.credentialId)))) return finish(fail("InvalidStateError", "That passkey is already saved here."));
  }

  // One proof (D139): the master password just typed in this window, or else the passkey PIN
  // (D86). Only after it does the site hear the person was verified. The window can't be reached
  // by a page, and the count lives where a page can't reset it. No guard means no way to count,
  // so nothing's signed.
  if (!guard) return { error: "locked" };
  const pin = proven ? null : await passkeyPinOf(c);
  if (proven) {
    // Nothing more to ask.
  } else if (!pin) {
    const chosen = typeof msg.newPin === "string" ? msg.newPin : "";
    if (!chosen) return { error: "choose" };
    const problem = pinProblem(chosen);
    if (problem) return { error: "badPin", message: problem };
    if (msg.newPinAgain !== chosen) return { error: "badPin", message: "Those two don't match." };
    await savePasskeyPin(c, await makePinVerifier(chosen));
    await clearPinTries(guard.store);
  } else {
    const typedPin = typeof msg.pin === "string" ? msg.pin : "";
    if (!typedPin) return { error: "pin", left: PIN_TRIES - (await pinTries(guard.store)) };
    const checked = await checkPasskeyPin(guard.store, pin, typedPin);
    if (!checked.ok) {
      if (checked.left > 0) return { error: "pin", left: checked.left };
      // The window stays, to say so and to take the master password.
      await guard.lockOut();
      return { error: "pinLocked" };
    }
  }
  // The vault can have locked while the PIN was being checked.
  if (!c.unlocked) return { error: "locked" };
  const uv = true;

  // Items marked to ask for the master password still ask, after the PIN. A master password
  // typed here a moment ago already answers that.
  const typed = typeof msg.verify === "string" ? msg.verify : "";
  const proved = proven || (!!typed && (await isThePerson(c, typed)));
  if (typed && !proved) return { error: "wrong" };

  if (req.op === "create") {
    const o = req.options as { user: { id: string; name: string; displayName?: string }; challenge: string; residentKey: string; _rp: string; exclude: { id: string }[] };
    const made = await makeCredential({
      rpId: o._rp,
      // A site's own name for itself is whatever it likes. The RP ID has been checked.
      rpName: o._rp,
      userHandle: o.user.id,
      userName: o.user.name,
      userDisplayName: o.user.displayName,
      challenge: o.challenge,
      origin: req.origin,
      crossOrigin: req.crossOrigin,
      topOrigin: req.topOrigin,
      uv,
      discoverable: o.residentKey !== "discouraged",
    });
    const existing = msg.attach ? loginFor(c, o._rp, o.user.name) : undefined;
    if (existing) {
      await c.update(existing.id, { ...existing.body, passkeys: [...(existing.body.passkeys ?? []), made.passkey] });
    } else {
      await c.saveNew(await saveTo(c), newBody("passkey", o._rp, { username: o.user.name, urls: [{ url: `https://${o._rp}` }], passkeys: [made.passkey] }));
    }
    c.sync().catch(() => undefined);
    const { passkey: _p, ...result } = made;
    return finish({ ok: true, result });
  }

  // Signing is the last thing that can stop this: the page that asked has to still be there.
  if (req.offerKey && !(await readOffers()).some((x) => x.key === req.offerKey)) return finish(fail("NotAllowedError", "The request wasn't allowed."));
  const o = req.options as { challenge: string; _rp: string; allow: { id: string }[] };
  const usable = usablePasskeys(allPasskeys(c), o._rp, o.allow.map((x) => x.id));
  const chosen = usable.find((u) => u.passkey.credentialId === msg.credentialId);
  if (!chosen) return finish(fail("NotAllowedError", "The request wasn't allowed."));
  // Only after a try that didn't work, only for one brought over, and only when asked to.
  const using = msg.otherWay === true && wasJustUsed(chosen.passkey) ? otherWay(chosen.passkey) : chosen.passkey;
  const item = c.get(chosen.itemId);
  if (item?.body.reprompt && !proved) return { error: "verify" };
  const { signCount, ...result } = await getAssertion({ passkey: using, challenge: o.challenge, origin: req.origin, crossOrigin: req.crossOrigin, topOrigin: req.topOrigin, uv });
  if (item) {
    // The counter it signed with is kept, so the next sign-in counts higher (nextSignCount).
    const passkeys = (item.body.passkeys ?? []).map((p) => (p.credentialId === chosen.passkey.credentialId ? { ...p, ...(using.backedUp === undefined ? {} : { backedUp: using.backedUp }), signCount, lastUsedAt: new Date().toISOString() } : p));
    c.update(item.id, { ...item.body, passkeys }).then(() => c.sync()).catch(() => undefined);
  }
  justUsed.set(chosen.passkey.credentialId, Date.now());
  return finish({ ok: true, result });
}
