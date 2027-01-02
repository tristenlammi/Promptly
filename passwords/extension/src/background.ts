// The extension's keeper of keys. Chrome kills this service worker whenever it likes,
// Firefox runs it as an event page, so nothing here depends on staying alive: the
// unlock secret sits in storage.session (memory only, trusted contexts only, the
// default in both engines), and top-level listeners re-register on every start.
import jsQR from "jsqr";

import { agoText, commitPending, linkIsSafe, type MailCode, rankMailCodes, savedDomainsOf, withPending } from "../../../frontend/src/passwords/core/connections";
import { parseOtpauth } from "../../../frontend/src/passwords/core/totp";
import { ApiError, OfflineError, VaultApi } from "../../../frontend/src/passwords/core/api";
import { fromB64u, b64u, randomBytes } from "../../../frontend/src/passwords/core/bytes";
import { decideOffer, type SaveOffer } from "../../../frontend/src/passwords/core/autofill/capture";
import { afterFill, codeStep, flowFor, loginToFillOnOpen, type OpenRules, openSteps, type TabFlow } from "../../../frontend/src/passwords/core/autofill/flow";
import { cleanBoxes, lessonFor, type Miss, withLesson, withMiss } from "../../../frontend/src/passwords/core/autofill/learn";
import { openSignedPack, ruleForHost } from "../../../frontend/src/passwords/core/autofill/rules";
import { generateForSite, generatePassphrase, generatePin, generateUsername, plusAddress } from "../../../frontend/src/passwords/core/generator";
import { aliasApi, aliasWord } from "../../../frontend/src/passwords/core/aliases";
import { baseDomain, type Candidate as Match, hostOf, isExactKind, isPrimary, isPrivateHost, lookalikeOf, matchItems, matchUrl, savedForHttps, siteKey, siteName } from "../../../frontend/src/passwords/core/match";
import { type Item, type ItemBody, newBody, type SiteRule } from "../../../frontend/src/passwords/core/model";
import { IdbStore } from "../../../frontend/src/passwords/core/store";
import { totpCode } from "../../../frontend/src/passwords/core/totp";
import { VaultClient, WrongPasswordError } from "../../../frontend/src/passwords/core/vault";
import { nativeHello, nativeHelloStatus } from "./native";
import { packKin, takeKin } from "../../../frontend/src/passwords/core/kin";
import { askKin, type FillChoice, type Given, kinSay, marksIn, type News, offered, readScope, saveTo, type Scope, scoped, setScope } from "./kin";
import { FROM_APP, type FromApp, toApp } from "./toapp";
import { answerAppLogin, type AppLoginRequest } from "./applogin";
import { PIN_KEEP_AFTER_LOCK_MS, type PinRecord, UnlockPin } from "../../../frontend/src/passwords/core/unlockpin";
import { canCheckClipboard, CLIP_ALARM, clearClipboardIfOurs, clipboardTest, watchClipboard, writeClipboard } from "./clipboard";
import { BrowserBookmarks, VaultBookmarks } from "./bookmarks";
import { addSyncMenus, browserSyncTick, handleBrowserSync, initBrowserSync, type SyncRequest } from "./browsersync";
import { type Base, bookmarkHash, bookmarksHtml, reconcile, syncableUrl, validItem } from "../../../frontend/src/passwords/core/bookmarks";
import { LiveChannel } from "../../../frontend/src/passwords/core/live";
import { handlePasskey, offerRows, useOffer } from "./passkeys";
import { packPublicKey } from "./rules-key";
import { HANDS_OFF, HELLO, APP_BUILD, type Candidate, type CardAsk, type ContentRequest, ext, type FillOutcome, type Lesson, type LockChoice, type LockWhen, type MenuRequest, type PageReport, type PageRequest, type SaveRequest, type StateOut, type ToContent } from "./rpc";

declare const __ENGINE__: string;

const store = new IdbStore("promptly-vault");
const KEEPALIVE = "keepalive";
const LOCK_ALARM = "autolock";
const SYNC_ALARM = "sync";
const LOCK_CHOICE = "lock_choice";
/** Only ever there with "Never" chosen, sealed under the same device key as the Secret Key. */
const KEPT_UNLOCK = "kept_unlock";
/** Alarms run every 30 to 60 s. A gap this long means the machine was asleep. */
const SLEEP_GAP_MS = 3 * 60 * 1000;
const UNCONFIRMED_TAG = "unconfirmed sign-up";
const TYPED_USER_MS = 5 * 60 * 1000;

let serverUrl: string | null = null;
let token: string | null = null;
let userId: string | null = null;
let client: VaultClient | null = null;
let booted: Promise<void> | null = null;
const frameReports = new Map<string, PageReport>(); // `${tabId}:${frameId}`
/** Re-reading the shared copy empties the index first. Nothing should answer from it until
 *  that's done: a popup asking then gets an empty list, and doesn't ask again. */
let reloading: Promise<unknown> = Promise.resolve();
let recents: Record<string, number> = {};

function makeClient(): VaultClient {
  const api = new VaultApi(serverUrl ?? "", () => token);
  return new VaultClient(api, store, __ENGINE__ === "firefox" ? "firefox" : "chromium");
}

/** storage.session survives a restart of this worker, and not a browser restart. */
const session = ext.storage.session;

/** Goes up at every lock, so work begun before one can't put a secret back after it. */
let locks = 0;

async function saveSecret(secret: Uint8Array, sessionToken: string | null, locksBefore: number, told = false): Promise<void> {
  await session.set({ unlock: b64u(secret), vaultSession: sessionToken });
  // If it can't be kept, this browser asks for the password after a restart. That's all.
  await keepSecretIfChosen((await lockChoice()).when).catch(() => undefined);
  if (locks !== locksBefore) {
    await session.remove(["unlock", "vaultSession"]);
    await store.deleteMeta(KEPT_UNLOCK);
  } else if (!told) kinSay({ what: "open" });
}

/** With "Never" the secret outlasts the browser, and with anything else it's not on the disk. */
async function keepSecretIfChosen(when: LockWhen): Promise<void> {
  // Of the app's profiles only the first keeps it. The others ask that one, so that a lock has
  // one place to take it from, also while they aren't running.
  if (when !== "never" || !scoped().first) return store.deleteMeta(KEPT_UNLOCK);
  const locksBefore = locks;
  const { unlock } = await session.get("unlock");
  if (!unlock) return;
  await client!.putDeviceSealed(KEPT_UNLOCK, { unlock });
  if (locks !== locksBefore) await store.deleteMeta(KEPT_UNLOCK);
}

async function boot(): Promise<void> {
  booted ??= (async () => {
    serverUrl = (await store.getMeta<string>("server_url")) ?? null;
    token = (await store.getMeta<string>("device_token")) ?? null;
    userId = (await store.getMeta<string>("user_id")) ?? null;
    recents = (await store.getMeta<Record<string, number>>("recents")) ?? {};
    await readScope(store);
    client = makeClient();
    let s = await session.get(["unlock", "vaultSession"]);
    let afterRestart = false;
    if (!s.unlock && (await lockChoice()).when === "never") {
      const kept = await client.getDeviceSealed<{ unlock: string }>(KEPT_UNLOCK).catch(() => null);
      if (kept?.unlock) {
        s = { unlock: kept.unlock, vaultSession: null };
        afterRestart = true;
      }
    }
    if (s.unlock) {
      try {
        await client.restoreSession(fromB64u(s.unlock as string), (s.vaultSession as string) ?? null);
        if (afterRestart) {
          await session.set({ unlock: s.unlock, vaultSession: null });
          void proveAfterRestart(client);
        }
        startKeepAlive();
        // Never unlocked with no timer running, whatever happened to the last one.
        if (!(await ext.alarms.get(LOCK_ALARM))) await touchLockTimer();
      } catch {
        await session.remove(["unlock", "vaultSession"]);
        await store.deleteMeta(KEPT_UNLOCK).catch(() => undefined);
        // This is a lock too, and an open vault page holds keys of its own.
        ext.runtime.sendMessage({ t: "locked" }).catch(() => undefined);
      }
    }
  })();
  return booted;
}

/** The session didn't outlast the browser, so ask for a new one. Offline, it can wait. */
async function proveAfterRestart(c: VaultClient): Promise<void> {
  await proveAgain(c);
}

/** Ask for a new session, which is the server's answer on whether this device still counts. With
 *  the key kept on this computer, a device that's been removed, a password that's been changed, a
 *  vault that's been reset (404), or Passwords being turned off has to stop it working here. */
async function proveAgain(c: VaultClient): Promise<boolean> {
  try {
    await c.reprove();
    await session.set({ vaultSession: c.api.session });
    // A socket signed in with the old session would be closed at its next check: use the new one now.
    live.stop();
    live.start(true);
    return true;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403 || e.status === 404)) await lockIfNever();
    return false;
  }
}

async function lockIfNever(): Promise<void> {
  if ((await lockChoice()).when === "never") await lock();
}

/** `fresh` is an unlock: the live channel connects at once, whatever it last failed at. */
function startKeepAlive(fresh = false) {
  // An alarm every 30 s keeps Chrome from dropping the decrypted index between uses
  // while unlocked. If it's dropped anyway, boot() brings it back.
  void keepAlarm(KEEPALIVE, 0.5);
  void keepAlarm(SYNC_ALARM, 1);
  live.start(fresh);
  if (!fresh) return;
  // A menu on a page that says it's locked looks again.
  ext.runtime.sendMessage({ t: "unlocked" }).catch(() => undefined);
  // So does an open page we have a login for: it was told nothing while the vault was locked.
  void ext.tabs.query({}).then((tabs) => {
    for (const t of tabs) if (t.id !== undefined && t.url && savedHere(t.url)) void send(t.id, 0, { t: "again" });
  }, () => undefined);
}

/** Creating an alarm that's already there replaces it and starts its wait again. boot() runs on
 *  every wake of the worker, so recreating them there kept pushing the minute's sync back, and
 *  a worker woken every 30 s could go minutes without one (2026-11-11, bookmarks 1-2 min late). */
async function keepAlarm(name: string, periodInMinutes: number): Promise<void> {
  const had = await ext.alarms.get(name).catch(() => undefined);
  if (had?.periodInMinutes === periodInMinutes) return;
  await ext.alarms.create(name, { periodInMinutes });
}

// ---- The live channel (core/live.ts, BOOKMARKS.md "When") ---------------------------------
// The server says "vault X is at revision N" as soon as another device writes to it, so a
// bookmark or a login made elsewhere is pulled in seconds. Only a number comes down it; the
// minute's alarm still runs, and covers any time the socket isn't there.
const live = new LiveChannel({
  baseUrl: () => serverUrl,
  credentials: async () => (client?.unlocked && token && client.api.session ? { token, session: client.api.session } : null),
  behind: async (revisions) => !!client?.unlocked && (await client.behind(revisions)),
  pull: livePull,
  refusedMs: 60_000,
});

async function livePull(): Promise<void> {
  await boot();
  if (!client?.unlocked) return;
  await safeSync();
  await runBookmarks();
}

/** `fillOnOpen`: every login's sign-in page, as it opens. `fillOnOpenHome`: plain http too, on the home network (D153, D154). */
type ExtSettings = { onClickOnly: boolean; neverHosts: string[]; mailCodes: boolean; fillOnOpen: boolean; fillOnOpenHome: boolean };

/** What only this extension has. */
async function extSettings(): Promise<ExtSettings> {
  return { onClickOnly: false, neverHosts: [], mailCodes: false, fillOnOpen: false, fillOnOpenHome: false, ...((await store.getMeta<Partial<ExtSettings>>("ext_settings")) ?? {}) };
}

async function setFillChoice(to: FillChoice | undefined): Promise<void> {
  if (!to) return;
  await store.setMeta("ext_settings", { ...(await store.getMeta<object>("ext_settings")), fillOnOpen: to.on === true, fillOnOpenHome: to.home === true });
}

/** The vault page's Settings screen writes these to the copy we share (kit.tsx). */
async function vaultSettings(): Promise<{ autoLockMinutes: number; lockOnSleep: boolean; clipboardSeconds: number }> {
  const s = (await store.getMeta<{ autoLockMinutes?: unknown; lockOnSleep?: unknown; clipboardSeconds?: unknown }>("settings")) ?? {};
  const number = (v: unknown, fallback: number, min: number) => (typeof v === "number" && Number.isFinite(v) && v >= min ? v : fallback);
  return { autoLockMinutes: number(s.autoLockMinutes, 15, 1), lockOnSleep: s.lockOnSleep !== false, clipboardSeconds: number(s.clipboardSeconds, 30, 1) };
}

/** This browser's own, and only ever set from its own pages: it isn't in anything that syncs, so
 *  no other device and no server can turn "Never" on. Until it's first set, the Settings screen's
 *  old values stand. */
async function lockChoice(): Promise<LockChoice> {
  const chosen = await store.getMeta<Partial<LockChoice>>(LOCK_CHOICE);
  const before = await vaultSettings();
  // In the desktop app the vault locks with the computer, unless they choose otherwise.
  return { when: validLockWhen(chosen?.when) ? chosen!.when! : APP_BUILD ? "browser" : Math.min(before.autoLockMinutes, 720), onSleep: typeof chosen?.onSleep === "boolean" ? chosen.onSleep : before.lockOnSleep };
}

function validLockWhen(w: unknown): w is LockWhen {
  return w === "browser" || w === "never" || (typeof w === "number" && Number.isFinite(w) && w >= 1 && w <= 24 * 60 * 7);
}

async function locksOnSleep(): Promise<boolean> {
  const c = await lockChoice();
  return c.when !== "never" && c.onSleep;
}

async function touchLockTimer(told = false) {
  const { when } = await lockChoice();
  if (!told && typeof when === "number") kinSay({ what: "used" });
  if (typeof when === "number") ext.alarms.create(LOCK_ALARM, { delayInMinutes: when });
  else await ext.alarms.clear(LOCK_ALARM);
}

async function lock(told = false) {
  // First, so nothing later can leave the way back in behind.
  locks++;
  if (!told) void lockChoice().then((c) => kinSay({ what: "locked", kept: c.when === "never" }));
  await store.deleteMeta(KEPT_UNLOCK).catch(() => undefined);
  // The keys go at once. Only telling the server waits, and it may not answer.
  const ending = client?.lock().catch(() => undefined);
  // A PIN works for a while after a lock, then goes (unlockpin.ts).
  await unlockPin.locked().catch(() => undefined);
  ext.alarms.create(PIN_ALARM, { delayInMinutes: PIN_KEEP_AFTER_LOCK_MS / 60000 + 1 });
  await session.remove(["unlock", "vaultSession", "flows", "pendingSave", "typedUsers", "deviceRequests", "beat", "onLoadDone"]);
  await ext.alarms.clear(KEEPALIVE);
  await ext.alarms.clear(LOCK_ALARM);
  await ext.alarms.clear(SYNC_ALARM);
  live.stop();
  booted = null;
  client = makeClient();
  // Nothing we copied should outlast the lock.
  await clearClipboardIfOurs().catch(() => undefined);
  updateBadgeAll();
  tellLocked();
  // A vault page has its own keys in memory, and goes back to its locked screen. That's so even
  // if this worker has just restarted and holds none itself.
  ext.runtime.sendMessage({ t: "locked" }).catch(() => undefined);
  await Promise.race([ending, new Promise((r) => setTimeout(r, 3000))]);
}

/** Firefox doesn't report "locked" from the idle API, and sleep isn't always reported
 *  on Chromium either. A timer that fires far later than asked means the machine slept. */
async function noticeSleep() {
  const now = Date.now();
  const { beat } = await session.get("beat");
  await session.set({ beat: now });
  if (typeof beat === "number" && now - beat > SLEEP_GAP_MS && client?.unlocked && (await locksOnSleep())) await lock();
}

async function onIdleState(state: string) {
  // Locked screen or sleep: lock the vault too, unless the person said not to.
  if (state !== "locked") return;
  await boot();
  if (await locksOnSleep()) await lock();
}

ext.alarms.onAlarm.addListener(async (a) => {
  await boot();
  if (a.name === LOCK_ALARM && typeof (await lockChoice()).when === "number") await lock();
  if (a.name === KEEPALIVE) await noticeSleep();
  // A worker that was stopped lost its socket. Waking it is the time to open another.
  if ((a.name === KEEPALIVE || a.name === SYNC_ALARM) && client?.unlocked) live.start();
  if (a.name === CLIP_ALARM) await clearClipboardIfOurs();
  if (a.name === PIN_ALARM) await unlockPin.expireIfStale();
  if (a.name === SYNC_ALARM && client?.unlocked) {
    await safeSync();
    await runBookmarks();
    await browserSyncTick();
    await refreshDeviceRequests();
  }
});

// A test build doesn't listen to the computer it runs on: with the test machine's screen locked,
// the browser reports "locked" as it starts and every vault under test locked itself seconds after
// its unlock. Tests send the same event themselves (the "idle" hook).
if (!__TEST_BUILD__) ext.idle.onStateChanged.addListener((state) => void onIdleState(state));

/** Did the last sync get through to the server? Unknown until one has run. */
let serverReached: boolean | undefined;

/** True when the server answered. A failure is kept quiet here (the local copy still works),
 *  so whoever shows "synced" has to ask. */
async function safeSync(): Promise<boolean> {
  if (!client?.unlocked) return false;
  let reached = false;
  try {
    reached = !(await client.sync()).offline;
  } catch (e) {
    // A 403 can be about one shared vault, so it's asking for a session that says if it's us.
    if (e instanceof ApiError && (e.status === 401 || e.status === 403) && (await proveAgain(client)) && e.status === 401) {
      try {
        reached = !(await client.sync()).offline;
      } catch (again) {
        /* the token's revoked or the server's gone: keep working from the local copy */
        if (again instanceof ApiError && again.status === 401) await lockIfNever();
      }
    }
  }
  serverReached = reached;
  // Open vault pages re-read the copy we share. Nobody listening is fine.
  ext.runtime.sendMessage({ t: "vaultChanged" }).catch(() => undefined);
  return reached;
}

// ---- Bookmarks (BOOKMARKS.md) -------------------------------------------------------------

type BookmarkState = { on: boolean; at?: string; total?: number; unsynced?: number; failed?: number; away?: boolean; held?: { fromBrowser: number; fromVault: number }; error?: string };

const bookmarkState = async () => ((await store.getMeta<BookmarkState>("bookmark_sync")) ?? { on: APP_BUILD }) as BookmarkState;

/** What the screens need to say what's going on, including how many this browser has. */
async function bookmarkStateForScreen() {
  const state = await bookmarkState();
  let inBrowser: number | undefined;
  if (ext.bookmarks) {
    try {
      inBrowser = (await new BrowserBookmarks().read()).filter((n) => n.url !== undefined).length;
    } catch {
      /* the count's a nicety */
    }
  }
  return { ...state, granted: !!ext.bookmarks, inBrowser };
}

let bookmarksRunning: Promise<void> | null = null;
let bookmarksAllowed: number | undefined;
/** A day: long enough that a server can't take them away a few at a time. */
const DELETION_WINDOW_MS = 24 * 60 * 60 * 1000;
let bookmarkFailure: string | null = null;
let bookmarksAgain = false;

/** One at a time. Changes while it runs are picked up by one more run. */
async function runBookmarks(allowUpTo?: number): Promise<void> {
  // A yes given while a run's going is for the next one.
  if (allowUpTo !== undefined) bookmarksAllowed = allowUpTo;
  if (bookmarksRunning) {
    bookmarksAgain = true;
    return bookmarksRunning;
  }
  bookmarksRunning = (async () => {
    do {
      bookmarksAgain = false;
      const allowed = bookmarksAllowed;
      bookmarksAllowed = undefined;
      await bookmarkPass(allowed);
    } while (bookmarksAgain);
  })().finally(() => {
    bookmarksRunning = null;
  });
  return bookmarksRunning;
}

async function bookmarkPass(allowUpTo: number | undefined) {
  const state = await bookmarkState();
  const allowMassDelete = allowUpTo !== undefined;
  // A held run waits for its answer. Locked, it catches up on the next run after unlocking.
  if (!state.on || !client?.unlocked || (state.held && !allowMassDelete)) return;
  if (!ext.bookmarks) {
    // Taken away in the browser's own settings. Saying nothing would look like an empty list.
    await store.setMeta("bookmark_sync", { ...state, error: "The browser isn't allowing access to bookmarks. Turn this off and on again." });
    return;
  }
  try {
    if (__TEST_BUILD__ && bookmarkFailure) throw new Error(bookmarkFailure);
    const vaultId = await marksIn(client);
    // In travel mode this vault's items are off the device on purpose. That isn't a deletion.
    if ((await store.getVaults()).find((v) => v.id === vaultId)?.hidden) return;
    let salt = await store.getMeta<string>("bookmark_salt");
    if (!salt) {
      salt = b64u(randomBytes(16));
      await store.setMeta("bookmark_salt", salt);
    }
    const browser = new BrowserBookmarks();
    if (APP_BUILD && !(await moveMarks(browser, vaultId, state, salt, allowUpTo))) return;
    const base = (await store.getMeta<Base>("bookmark_base")) ?? {};
    const now = Date.now();
    const recent = ((await store.getMeta<{ at: number; n: number }[]>("bookmark_deletes")) ?? []).filter((d) => now - d.at < DELETION_WINDOW_MS);
    // "Keep them everywhere" was the answer: this run brings back what was deleted elsewhere too.
    const keepAll = !!(await store.getMeta<boolean>("bookmark_keep"));
    const r = await reconcile(browser, new VaultBookmarks(client, vaultId), base, { hash: bookmarkHash(salt), newId: () => crypto.randomUUID(), deletedLately: recent.reduce((sum, d) => sum + d.n, 0), allowUpTo, keepAll });
    // Turned off while that ran: what it was doing has finished, and off stays off.
    if (!(await bookmarkState()).on) return;
    if (r.status === "held") {
      await store.setMeta("bookmark_sync", { ...state, held: { fromBrowser: r.fromBrowser, fromVault: r.fromVault } });
      updateBadgeAll();
      return;
    }
    await store.setMeta("bookmark_base", r.base);
    if (keepAll) await store.setMeta("bookmark_keep", false);
    // A person's yes starts the count again.
    await store.setMeta("bookmark_deletes", allowMassDelete ? [] : r.deleted ? [...recent, { at: now, n: r.deleted }] : recent);
    // This browser and its own copy of the vault now agree. Whether the server (and so the
    // other browsers) has it is a separate thing, and "synced" mustn't claim it when it doesn't.
    const reached = r.wroteVault ? await safeSync() : serverReached !== false;
    if (!(await bookmarkState()).on) return;
    await store.setMeta("bookmark_sync", { on: true, at: reached ? new Date().toISOString() : state.at, total: r.total, unsynced: browser.unsynced, failed: r.counts.failed, away: !reached });
  } catch (e) {
    if (!(await bookmarkState()).on) return;
    await store.setMeta("bookmark_sync", { ...state, error: e instanceof Error ? e.message : "Couldn't sync bookmarks" });
  }
}

/** This profile's bookmarks are in another vault from now on (D163). What changed here goes to the
 *  one before, then its bookmarks go from this browser, and the new one's come. Nothing is moved
 *  between the vaults. False: not now. */
async function moveMarks(browser: BrowserBookmarks, to: string, state: BookmarkState, salt: string, allowUpTo: number | undefined): Promise<boolean> {
  const from = (await store.getMeta<string>("bookmark_vault")) ?? (await client!.personalVaultId());
  const base = (await store.getMeta<Base>("bookmark_base")) ?? {};
  if (from !== to && Object.keys(base).length) {
    const old = (await store.getVaults()).find((v) => v.id === from);
    if (old?.hidden) return false;
    if (old) {
      const r = await reconcile(browser, new VaultBookmarks(client!, from), base, { hash: bookmarkHash(salt), newId: () => crypto.randomUUID(), deletedLately: 0, allowUpTo });
      if (r.status === "held") {
        await store.setMeta("bookmark_sync", { ...state, held: { fromBrowser: r.fromBrowser, fromVault: r.fromVault } });
        updateBadgeAll();
        return false;
      }
    }
    // In this order: with the comparison begun afresh, an empty browser deletes nothing anywhere.
    await store.setMeta("bookmark_base", {});
    await store.setMeta("bookmark_deletes", []);
    // A vault that is gone took its copies along. What is here stays, and goes to the new one.
    if (old) await store.setMeta("bookmark_clear", true);
  }
  if (await store.getMeta<boolean>("bookmark_clear")) {
    // The inner ones first: a folder goes when it's empty, and stays if something else is in it.
    for (const n of (await browser.read()).reverse()) await browser.remove(n.node).catch(() => undefined);
    await store.setMeta("bookmark_clear", false);
  }
  if (from !== to || !(await store.getMeta<string>("bookmark_vault"))) await store.setMeta("bookmark_vault", to);
  return true;
}

let bookmarkTimer: ReturnType<typeof setTimeout> | undefined;
/** Long enough for a folder move or an import to finish, short enough to feel immediate. The
 *  other browsers hear of it over the live channel as soon as it's pushed. */
const BOOKMARK_SETTLE_MS = 1000;
/** A folder move or an import is many events. The worker may die first, and then the next
 *  alarm does the same job, because a run compares states and doesn't need the events. */
function bookmarksChanged() {
  clearTimeout(bookmarkTimer);
  bookmarkTimer = setTimeout(() => {
    void boot().then(() => runBookmarks());
  }, BOOKMARK_SETTLE_MS);
}

function listenToBookmarks() {
  const b = ext.bookmarks;
  if (!b) return; // Not granted, or this browser hasn't got it.
  for (const event of [b.onCreated, b.onRemoved, b.onChanged, b.onMoved, b.onChildrenReordered, b.onImportEnded]) {
    if (event && !event.hasListener(bookmarksChanged)) event.addListener(bookmarksChanged);
  }
}
listenToBookmarks();
// Open tabs, sent tabs, history and the reading list (browsersync.ts, SYNC.md).
initBrowserSync({ boot, client: () => client, store });

// ---- A new device asking to join (plan 3.4) ----------------------------------------------

async function refreshDeviceRequests() {
  if (!client?.unlocked) return;
  let count: number;
  try {
    count = (await client.api.deviceRequests()).length;
  } catch {
    return; // Offline, or the session needs proving again: the next sync sorts that out.
  }
  const before = (await session.get("deviceRequests")).deviceRequests ?? 0;
  if (count === before) return;
  await session.set({ deviceRequests: count });
  updateBadgeAll();
}

// ---- Site access: everywhere after an explanation, or only on click -----------------

const ALL_SITES = ["https://*/*", "http://*/*"];
const FIELDS_SCRIPT = "promptly-fields";
const PASSKEY_SCRIPT = "promptly-passkey";

async function hasAllSites(): Promise<boolean> {
  return ext.permissions.contains({ origins: ALL_SITES });
}

async function setSiteAccess(onClickOnly: boolean) {
  const s = await extSettings();
  await store.setMeta("ext_settings", { ...s, onClickOnly });
  await applySiteAccess();
}

/** On click is the setting, or the browser hasn't given us every site. */
async function fillsOnClickOnly(): Promise<boolean> {
  return (await extSettings()).onClickOnly || !(await hasAllSites());
}

let accessQueue: Promise<unknown> = Promise.resolve();

/** Several events can ask at once, and registering a script twice throws. */
function applySiteAccess(): Promise<void> {
  const run = accessQueue.then(applySiteAccessNow, applySiteAccessNow);
  accessQueue = run.catch(() => undefined);
  return run;
}

async function applySiteAccessNow() {
  const registered = new Set((await ext.scripting.getRegisteredContentScripts().catch(() => [])).map((x) => x.id));
  if (await fillsOnClickOnly()) {
    // The passkey wrapper is useless without the fields script, which is its bridge, so
    // neither stays. WebAuthn then belongs to the browser alone (DECISIONS).
    const drop = [FIELDS_SCRIPT, PASSKEY_SCRIPT].filter((id) => registered.has(id));
    if (drop.length) await ext.scripting.unregisterContentScripts({ ids: drop });
    return;
  }
  if (!registered.has(FIELDS_SCRIPT)) {
    await ext.scripting.registerContentScripts([{ id: FIELDS_SCRIPT, js: ["content.js"], matches: ALL_SITES, allFrames: true, runAt: "document_start", persistAcrossSessions: true }]);
  }
  if (!registered.has(PASSKEY_SCRIPT)) {
    await ext.scripting.registerContentScripts([{ id: PASSKEY_SCRIPT, js: ["passkey-main.js"], matches: ["https://*/*", "http://localhost/*", "http://*.localhost/*"], allFrames: true, runAt: "document_start", world: "MAIN", persistAcrossSessions: true } as chrome.scripting.RegisteredContentScript]);
  }
}

declare const __TEST_BUILD__: boolean;

ext.runtime.onInstalled.addListener(() => {
  applySiteAccess().catch(() => undefined);
  // WebDriver can't navigate Firefox to an extension page, so a test build opens one.
  if (__TEST_BUILD__ && __ENGINE__ === "firefox") ext.tabs.create({ url: ext.runtime.getURL("vault.html") });
  ext.contextMenus.removeAll(() => {
    ext.contextMenus.create({ id: "fill", title: "Fill from Promptly Passwords", contexts: ["editable"] });
    ext.contextMenus.create({ id: "generate", title: "Generate a password here", contexts: ["editable"] });
    addSyncMenus();
  });
});
ext.permissions.onAdded?.addListener(() => applySiteAccess().catch(() => undefined));
ext.permissions.onRemoved?.addListener(() => applySiteAccess().catch(() => undefined));
ext.runtime.onStartup?.addListener(() => {
  applySiteAccess().catch(() => undefined);
  // With "Never" there's a vault to bring back, for the badge and for syncing, before anyone asks.
  boot().then(updateBadgeAll).catch(() => undefined);
});

// ---- Fill -----------------------------------------------------------------------------

function loginItems(): Item[] {
  return client?.unlocked ? offered(client.allItems()) : [];
}

// ---- Which pages the vault has a login for -----------------------------------------------
// Every page asks, and nearly none has one. An index answers those without a look through the
// vault. It's made again when an item changes, or which vaults this profile offers (D162), and it
// goes with the keys at a lock.

type SiteIndex = { of: VaultClient; at: number; scope: Scope; keys: Set<string>; rules: Item[]; matches: Map<string, Match[]> };
let siteIndex: SiteIndex | null = null;

function sites(): SiteIndex | null {
  if (!client?.unlocked) return (siteIndex = null);
  if (siteIndex && siteIndex.of === client && siteIndex.at === client.itemChanges && siteIndex.scope === scoped()) return siteIndex;
  const at = client.itemChanges;
  const keys = new Set<string>();
  const all = client.allItems({ includeSystem: true });
  // Which boxes a page has is the same in every profile. Only the logins are offered or not.
  const rules = all.filter((i) => i.body.kind === "site_rule" && i.body.rule);
  for (const item of offered(all)) {
    if (item.body.kind !== "login" || item.body.archived) continue;
    for (const u of item.body.urls ?? []) {
      const key = siteKey(u.url);
      if (key) keys.add(key);
    }
  }
  return (siteIndex = { of: client, at, scope: scoped(), keys, rules, matches: new Map() });
}

/** Whether some login is saved for this page's own host and port. */
function savedHere(url: string): boolean {
  const key = siteKey(url);
  return !!key && !!sites()?.keys.has(key);
}

/** The logins for a page that has one of its own, worked out once until the vault changes. */
function matchesHere(url: string): Match[] {
  const index = sites();
  if (!index || !savedHere(url)) return [];
  const known = index.matches.get(url);
  if (known) return known;
  const found = matchItems(loginItems(), url).filter((m) => isPrimary(m.kind));
  if (index.matches.size >= 30) index.matches.clear();
  index.matches.set(url, found);
  return found;
}

function canReveal(item: Item): boolean {
  return client?.canReveal(item.vaultId) ?? false;
}

/** Logins for this page, best first. Ones Auto judges to be for another service on the same
 *  domain come last, marked `other`: they're listed apart, under "Other logins for ...". */
function candidatesFor(url: string): Candidate[] {
  return matchItems(loginItems(), url, recents).map(({ item, downgrade, kind }) => ({
    id: item.id,
    title: item.body.title,
    username: item.body.username ?? "",
    // A fill-only member can fill a code, and can't be shown one.
    hasTotp: !!item.body.totp?.secret && canReveal(item),
    kind: item.body.kind,
    downgrade,
    reprompt: !!item.body.reprompt,
    other: !isPrimary(kind),
  }));
}

/** What a panel or menu shows for a page: its logins, the domain the other ones are on, and
 *  the saved site it only looks like when nothing's offered (D93: never filled, but said). */
function pageRows(list: Candidate[], url: string): { candidates: Candidate[]; site: string; lookalike: string | null } {
  const host = hostOf(url);
  return { candidates: list, site: siteName(url), lookalike: host && !list.length ? lookalikeOf(host, savedDomains()) : null };
}

/** Mid-flow, the item already chosen goes first (plan 6.3). */
async function orderedCandidates(tabId: number, url: string): Promise<Candidate[]> {
  const list = candidatesFor(url);
  const flow = flowFor((await getFlows())[String(tabId)], hostOf(url) ?? "", sameSite);
  if (flow) list.sort((a, b) => (a.id === flow.itemId ? -1 : b.id === flow.itemId ? 1 : 0));
  return list;
}

function savedDomains(): string[] {
  const out: string[] = [];
  for (const i of loginItems()) for (const u of i.body.urls ?? []) {
    const h = hostOf(u.url);
    if (h) out.push(h);
  }
  return out;
}

type FrameRow = { frameId: number; url: string; parentFrameId: number; documentId?: string };

async function frames(tabId: number): Promise<FrameRow[]> {
  try {
    const list = await ext.webNavigation.getAllFrames({ tabId });
    return (list ?? []).map((f) => ({ frameId: f.frameId, url: f.url, parentFrameId: f.parentFrameId, documentId: (f as unknown as { documentId?: string }).documentId }));
  } catch {
    return [{ frameId: 0, url: (await ext.tabs.get(tabId)).url ?? "", parentFrameId: -1 }];
  }
}

/** To one frame. With a documentId (Chromium), to the document that was checked and no
 *  other: navigate the frame and this fails instead of reaching whatever's there now. */
async function send<T>(tabId: number, frameId: number, msg: ToContent, documentId?: string): Promise<T | undefined> {
  if (__TEST_BUILD__) countMessage(tabId, `to:${msg.t}`);
  const pinned = documentId && __ENGINE__ !== "firefox" && !(__TEST_BUILD__ && testFlags.noDocumentId);
  try {
    return (await ext.tabs.sendMessage(tabId, msg, pinned ? ({ documentId } as chrome.tabs.MessageSendOptions) : { frameId })) as T;
  } catch {
    return undefined;
  }
}

/** A frame that won't answer soon gets left out. A page mustn't be able to hold a check
 *  open by keeping one of its frames busy, with the window that gives it to swap another. */
function inTime<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

const REPORT_MS = 800;

/** The last report from a frame, or a fresh one: a restarted worker has none. */
async function reportOf(tabId: number, frameId: number): Promise<PageReport | undefined> {
  return frameReports.get(`${tabId}:${frameId}`) ?? send<PageReport>(tabId, frameId, { t: "report" });
}

/** Puts the content script in place if site access is "on click". */
async function ensureContent(tabId: number) {
  const pong = await inTime(send<PageReport>(tabId, 0, { t: "report" }), REPORT_MS);
  if (pong) return;
  // A page the browser won't let anyone script fails, and one that's asleep never answers.
  await inTime(ext.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] }), 2000);
}

/** The desktop app knows the address in front, and not which of the tabs here that is. Two on one
 *  address are common: a server's pages all go to its sign-in page once it has signed you out.
 *  A hidden one must not be filled, or asked. Of two in a split, it's the one used last. */
async function frontTab(url: string): Promise<chrome.tabs.Tab | null> {
  const all = (await ext.tabs.query({})).filter((t) => t.url === url && t.id !== undefined);
  if (all.length < 2) return all[0] ?? null;
  const looked = await Promise.all(
    all.map(async (tab) => {
      const said = await inTime(send<{ visible: boolean; at: number }>(tab.id!, 0, { t: "inFront" }), 500);
      if (said) return { tab, ...said };
      // Open since before the extension was: it has no script of ours to answer.
      const plain = await inTime(ext.scripting.executeScript({ target: { tabId: tab.id! }, func: () => document.visibilityState === "visible" }), 500);
      return { tab, visible: plain?.[0]?.result === true, at: 0 };
    }),
  );
  return looked.filter((x) => x.visible).sort((a, b) => b.at - a.at)[0]?.tab ?? null;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function sameSite(a: string, b: string): boolean {
  return baseDomain(a) !== null && baseDomain(a) === baseDomain(b);
}

/** Which roles from this form kind get which values from the item. */
async function valuesFor(body: ItemBody): Promise<Record<string, string>> {
  const v: Record<string, string> = {};
  const put = (k: string, x?: string | null) => {
    if (x) v[k] = x;
  };
  put("username", body.username);
  put("email", body.username?.includes("@") ? body.username : body.email);
  put("password", body.password);
  put("current-password", body.password);
  // Changing it on the site: the new one was saved first, so this can't lose it.
  put("new-password", body.pendingPassword);
  put("confirm-password", body.pendingPassword);
  if (body.totp?.secret) v.otp = await totpCode(body.totp);
  put("card-number", body.cardNumber);
  put("card-name", body.cardholder);
  put("card-cvv", body.cardCvv);
  put("card-exp-month", body.cardExpMonth);
  put("card-exp-year", body.cardExpYear);
  if (body.cardExpMonth && body.cardExpYear) put("card-exp", `${body.cardExpMonth.padStart(2, "0")}/${body.cardExpYear.slice(-2)}`);
  put("first-name", body.firstName);
  put("last-name", body.lastName);
  if (body.firstName || body.lastName) put("full-name", [body.firstName, body.lastName].filter(Boolean).join(" "));
  put("address1", body.address1);
  put("address2", body.address2);
  put("city", body.city);
  put("state", body.state);
  put("postcode", body.postcode);
  put("country", body.country);
  put("phone", body.phone);
  put("company", body.company);
  if (body.kind === "identity") put("email", body.email);
  return v;
}

/** Only what a frame has boxes for. A frame holding the security code box never gets the
 *  card number, whatever else was approved. */
function valuesForRoles(values: Record<string, string>, roles: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const role of roles) {
    if (values[role]) out[role] = values[role];
    if (role === "otp-digit" && values.otp) out.otp = values.otp;
    // Each stands in for the other when filling.
    if (role === "email" && values.username) out.username = values.username;
    if (role === "username" && values.email) out.email = values.email;
  }
  return out;
}

const hasValueFor = (values: Record<string, string>, roles: string[]) => Object.keys(valuesForRoles(values, roles)).length > 0;

type FillOptions = {
  confirmOrigin?: string;
  confirmDowngrade?: boolean;
  confirmLookalike?: boolean;
  confirmCard?: boolean;
  confirmFrames?: string[];
  reprompted?: boolean;
  /** An identity, for any form with boxes for it, also one it is not offered on. */
  details?: boolean;
  /** The menu's frame: it fills there and nowhere else. */
  onlyFrame?: number;
  /** Asked while our menu lies over the page: boxes under it count too, so that nothing goes in
   *  that wasn't named. Only for the question; filling looks again. */
  underMenu?: boolean;
};

type FrameFill = { frameId: number; url: string; origin: string; documentId?: string; roles: string[] };

const ROLE_NAMES: Record<string, string> = {
  username: "username",
  email: "email",
  password: "password",
  "current-password": "password",
  "new-password": "new password",
  "confirm-password": "new password",
  otp: "code",
  "otp-digit": "code",
  "card-number": "card number",
  "card-name": "name on card",
  "card-exp": "card expiry",
  "card-exp-month": "card expiry",
  "card-exp-year": "card expiry",
  "card-cvv": "security code",
  "first-name": "name",
  "last-name": "name",
  "full-name": "name",
  address1: "address",
  address2: "address",
  city: "city",
  state: "state",
  postcode: "postcode",
  country: "country",
  phone: "phone",
  company: "company",
};

/** What a confirmation should say will go in, in words, once each. */
function namesOf(values: Record<string, string>, roles: string[]): string[] {
  return [...new Set(roles.filter((r) => hasValueFor(values, [r])).map((r) => ROLE_NAMES[r] ?? r))];
}

async function fill(tabId: number, itemId: string, opts: FillOptions): Promise<FillOutcome> {
  if (!client?.unlocked) return { ok: false, reason: "locked" };
  const item = client.get(itemId);
  if (!item) return { ok: false, reason: "no-fields" };
  if (item.body.reprompt && !opts.reprompted) return { ok: false, reason: "reprompt" };
  await ensureContent(tabId);

  const list = await frames(tabId);
  const asked = await Promise.all(list.map(async (f) => ({ f, report: await inTime(send<PageReport>(tabId, f.frameId, { t: "report", fresh: !opts.underMenu, details: opts.details }, f.documentId), REPORT_MS) })));
  const reports = asked
    .filter(({ f, report }) => report && report.fieldCount > 0 && (opts.onlyFrame === undefined || f.frameId === opts.onlyFrame))
    .map(({ f, report }) => ({ frameId: f.frameId, documentId: f.documentId, url: report!.url || f.url, report: report! }))
    // An opaque origin is nobody's, whatever the address says.
    .filter((r) => r.report.origin !== "null" && r.report.origin === originOf(r.url));
  const topUrl = list.find((f) => f.frameId === 0)?.url ?? "";
  if (!reports.length) {
    if (asked.every(({ report }) => !report)) return { ok: false, reason: "no-answer" };
    if (asked.some(({ report }) => report?.covered)) return { ok: false, reason: "covered" };
    if (asked.some(({ f, report }) => f.frameId === 0 && report?.passwordShown)) void noteMiss(itemId, topUrl);
    return { ok: false, reason: "no-fields" };
  }

  const values = await valuesFor(item.body);
  // Cards and identities aren't tied to a site: they need a confirmation (the popup),
  // never one inline click. Hosted card fields often sit in a frame each, so every frame
  // with a box for this item takes part, and each frame on another origin is named first.
  const siteless = item.body.kind === "card" || item.body.kind === "identity";
  let targets: FrameFill[];
  let host: string;

  if (siteless) {
    const usable = reports.filter((r) => hasValueFor(values, r.report.roles));
    if (!usable.length) return { ok: false, reason: "no-fields" };
    const others = [...new Set(usable.map((r) => originOf(r.url)).filter((o) => o !== originOf(topUrl)))];
    if (!opts.confirmCard || others.some((o) => !opts.confirmFrames?.includes(o))) return { ok: false, reason: "confirm-card", frames: others, fills: namesOf(values, usable.flatMap((r) => r.report.roles)) };
    targets = usable.map((r) => ({ frameId: r.frameId, documentId: r.documentId, origin: r.report.origin, url: r.url, roles: r.report.roles }));
    host = hostOf(topUrl) ?? "";
  } else {
    // Which frame? Prefer one whose origin matches the item. A frame on a different
    // origin from the item needs a confirmation that shows the real origin.
    const urls = item.body.urls ?? [];
    const exactHost = (url: string) => {
      const h = hostOf(url) ?? "";
      return urls.some((u) => hostOf(u.url) === h);
    };
    // No prompt in an iframe only for an exact-host match to the item, on the page's site.
    const frameIsPlain = (r: { frameId: number; url: string }) => r.frameId === 0 || (exactHost(r.url) && sameSite(hostOf(r.url) ?? "", hostOf(topUrl) ?? ""));
    const matching = reports.filter((r) => urls.some((u) => matchUrl(u, r.url, { itemMatch: item.body.match })));
    let chosen = matching.find((r) => r.frameId === 0) ?? matching[0];
    if (!chosen) {
      // No saved URL matches anywhere here: the person chose it by hand from the popup.
      chosen = reports.find((r) => r.frameId === 0) ?? reports[0];
      if (opts.confirmOrigin !== originOf(chosen.url)) return { ok: false, reason: "confirm-origin", origin: originOf(chosen.url), fills: namesOf(values, chosen.report.roles) };
    } else if (!frameIsPlain(chosen) && opts.confirmOrigin !== originOf(chosen.url)) {
      return { ok: false, reason: "confirm-origin", origin: originOf(chosen.url), fills: namesOf(values, chosen.report.roles) };
    }

    host = hostOf(chosen.url) ?? "";
    // Saved over https, page on http.
    const scheme = originOf(chosen.url).split(":")[0];
    if (scheme === "http" && urls.some((u) => savedForHttps(u.url)) && !opts.confirmDowngrade) {
      return { ok: false, reason: "confirm-downgrade", origin: originOf(chosen.url), fills: namesOf(values, chosen.report.roles) };
    }
    if (!matching.length && !opts.confirmLookalike) {
      const looks = lookalikeOf(host, savedDomains());
      if (looks) return { ok: false, reason: "confirm-lookalike", origin: originOf(chosen.url), lookalike: looks, fills: namesOf(values, chosen.report.roles) };
    }

    // A login split across frames: the rest of it, only from frames that pass with no
    // prompt, and only the boxes the first frame doesn't have.
    const chosenFrame = chosen;
    targets = [{ frameId: chosen.frameId, documentId: chosen.documentId, origin: chosen.report.origin, url: chosen.url, roles: chosen.report.roles }];
    for (const r of matching) {
      if (r.frameId === chosenFrame.frameId || !frameIsPlain(r)) continue;
      const missing = r.report.roles.filter((role) => !chosenFrame.report.roles.includes(role));
      if (hasValueFor(values, missing)) targets.push({ frameId: r.frameId, documentId: r.documentId, origin: r.report.origin, url: r.url, roles: missing });
    }
  }

  if (__TEST_BUILD__ && testFlags.fillDelayMs) await new Promise((r) => setTimeout(r, testFlags.fillDelayMs));
  // One frame at a time: filling moves focus, and frames at once fight over it.
  const answers: ({ filled: string[]; left?: string[] } | undefined)[] = [];
  for (const t of targets) {
    const answer = await inTime(send<{ filled: string[]; left?: string[] }>(tabId, t.frameId, { t: "doFill", values: valuesForRoles(values, t.roles), origin: t.origin, details: opts.details }, t.documentId), 5000);
    answers.push(answer);
    if (__TEST_BUILD__) testLog.doFills.push({ tabId, url: t.url, keys: Object.keys(valuesForRoles(values, t.roles)), filled: answer?.filled });
  }
  if (answers.every((a) => !a)) return { ok: false, reason: "no-frame" };
  const filled = [...new Set(answers.flatMap((a) => a?.filled ?? []))];
  if (!filled.length) {
    if (!siteless && targets[0].frameId === 0) void noteMiss(itemId, topUrl);
    return { ok: false, reason: "no-fields" };
  }
  const left = namesOf(values, answers.flatMap((a) => a?.left ?? []));

  await markUsed(itemId);
  const flows = await getFlows();
  flows[String(tabId)] = { ...afterFill(flows[String(tabId)], itemId, host, filled, sameSite), unsent: undefined };
  await session.set({ flows });
  await touchLockTimer();
  return { ok: true, filled, left };
}

async function getFlows(): Promise<Record<string, TabFlow>> {
  return ((await session.get("flows")).flows as Record<string, TabFlow>) ?? {};
}

// ---- 2FA after sign-in (plan 6.3) --------------------------------------------------------

const codeTimers = new Map<number, ReturnType<typeof setTimeout>>();

/** The page changed, and a sign-in may have moved on. Waits a moment, since pages draw
 *  their code box late, and doesn't restart for a page that won't stop changing. */
function scheduleCodeStep(tabId: number) {
  if (codeTimers.has(tabId)) return;
  codeTimers.set(
    tabId,
    setTimeout(() => {
      codeTimers.delete(tabId);
      runCodeStep(tabId).catch(() => undefined);
    }, 1200),
  );
}

async function runCodeStep(tabId: number) {
  if (!client?.unlocked) return;
  const flows = await getFlows();
  const tab = await ext.tabs.get(tabId).catch(() => null);
  const flow = flowFor(flows[String(tabId)], hostOf(tab?.url ?? "") ?? "", sameSite);
  if (!flow || flow.otpDone) return;
  const item = client.get(flow.itemId);
  // Fill-only members aren't shown codes, and the clipboard is showing.
  const hasTotp = !!item?.body.totp?.secret && canReveal(item);
  if (!hasTotp) return;
  const list = await frames(tabId);
  const reports = await Promise.all(list.map((f) => inTime(send<PageReport>(tabId, f.frameId, { t: "report", fresh: true }, f.documentId), REPORT_MS)));
  if (!reports[list.findIndex((f) => f.frameId === 0)]) return; // A page we can't read tells us nothing.
  const roles = reports.flatMap((r) => r?.roles ?? []);
  const step = codeStep(flow, hasTotp, {
    hasCodeField: roles.includes("otp") || roles.includes("otp-digit"),
    hasPasswordField: roles.includes("password") || roles.includes("current-password"),
  });
  if (step !== "copy") return;
  flows[String(tabId)] = { ...flow, otpDone: true };
  await session.set({ flows });
  const code = await totpCode(item!.body.totp!);
  if (!(await writeClipboard(code))) return;
  const { clipboardSeconds } = await vaultSettings();
  await watchClipboard(code, clipboardSeconds);
  const text = `Code copied. Clears in ${clipboardSeconds} seconds.`;
  if (__TEST_BUILD__) testLog.notices.push(text);
  await send(tabId, 0, { t: "notice", text });
}

// ---- Badge ---------------------------------------------------------------------------

/** The desktop app draws the key button, so it's told what it says. */
function tellLocked() {
  if (!APP_BUILD) return;
  void toApp({ t: "app:locked", on: !client?.unlocked }).catch(() => undefined);
  void giveTabsKey();
}

let tabsKeyGiven: string | null = null;

/** The app keeps this one key, wrapped by Windows, so that a tab can come from another device
 *  while the vault is locked (core/tablink.ts). */
async function giveTabsKey() {
  if (!client?.unlocked) {
    // The app forgets it when somebody signs out, so it's given with every unlock.
    tabsKeyGiven = null;
    return;
  }
  try {
    const { raw, scope } = await client.browserTabsKey();
    const m = { key: b64u(raw), scope, device: (await store.getMeta<string>("device_id")) ?? undefined };
    raw.fill(0);
    if (tabsKeyGiven === m.key + m.device) return;
    await toApp({ t: "app:tabs-key", ...m });
    tabsKeyGiven = m.key + m.device;
  } catch {
    /* The first sync hasn't been yet, or the app isn't listening: with the next one. */
  }
}

async function setBadge(tabId: number, url: string, text: string, color: string, title: string) {
  if (APP_BUILD) return void (await toApp({ t: "app:badge", url, text }).catch(() => undefined));
  await ext.action.setBadgeText({ tabId, text }).catch(() => undefined);
  await ext.action.setBadgeBackgroundColor({ tabId, color }).catch(() => undefined);
  await ext.action.setTitle({ tabId, title }).catch(() => undefined);
}

async function updateBadge(tabId: number, url: string | undefined) {
  if (!url) return;
  const asking = client?.unlocked ? ((await session.get("deviceRequests")).deviceRequests ?? 0) : 0;
  if (asking) {
    return setBadge(tabId, url, "!", "#B3261E", "Promptly Passwords: a new device is asking to join");
  }
  if ((await offerRows(tabId, client)).length) {
    return setBadge(tabId, url, "PK", "#D97757", "Promptly Passwords: a passkey is ready for this site");
  }
  // Only this site's own logins: another service's on the same domain isn't one to count.
  const n = client?.unlocked ? candidatesFor(url).filter((c) => !c.other).length : 0;
  await setBadge(tabId, url, n ? String(n) : "", "#D97757", "Promptly Passwords");
}

function updateBadgeAll() {
  tellLocked();
  ext.tabs.query({}, (tabs) => {
    for (const t of tabs) if (t.id !== undefined) updateBadge(t.id, t.url);
  });
}

ext.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === "complete" || info.url) {
    boot().then(() => updateBadge(tabId, tab.url));
  }
  // WebKit tells of an address that changed without a load here, and nowhere else.
  if (info.url && !ext.webNavigation.onHistoryStateUpdated) void send(tabId, 0, { t: "routeChanged" });
});
ext.tabs.onRemoved.addListener(async (tabId) => {
  for (const k of frameReports.keys()) if (k.startsWith(`${tabId}:`)) frameReports.delete(k);
  // Each only written if this tab's in it: any tab closing shouldn't rewrite what other
  // tabs are in the middle of changing.
  const flows = await getFlows();
  if (flows[String(tabId)]) {
    delete flows[String(tabId)];
    await session.set({ flows });
  }
  const typed = await typedUsers();
  if (typed[String(tabId)]) {
    delete typed[String(tabId)];
    await session.set({ typedUsers: typed });
  }
  const opened = await openDone();
  if (opened[String(tabId)]) {
    delete opened[String(tabId)];
    await session.set({ onLoadDone: opened });
  }
  // A password offered for saving doesn't outlast the page it was for.
  const waiting = ((await session.get("pendingSave")).pendingSave as PendingSave[]) ?? [];
  if (waiting.some((x) => x.tabId === tabId)) await session.set({ pendingSave: waiting.filter((x) => x.tabId !== tabId) });
});

// Single-page apps change route with no load. Tell that frame to look again, within its
// own budget. onHistoryStateUpdated is the only way to see pushState from outside the page.
// WebKit has no such event: `tabs.onUpdated` above.
ext.webNavigation.onHistoryStateUpdated?.addListener(({ tabId, frameId }) => {
  void send(tabId, frameId, { t: "routeChanged" });
});

// ---- Saving what someone typed --------------------------------------------------------

type PendingSave = { tabId: number; frameId: number; offer: SaveOffer; submittedKind: string; at: number };
/** `box`, on `site`: where it was typed, on a page we couldn't read (D155). */
type TypedUser = { username: string; host: string; at: number; box?: string; site?: string };

/** The newest live offer for a tab. Offers are kept per frame, so one frame can't replace
 *  or clear another's. */
async function pendingSave(tabId: number): Promise<PendingSave | null> {
  const list = ((await session.get("pendingSave")).pendingSave as PendingSave[]) ?? [];
  const live = list.filter((x) => x.tabId === tabId && Date.now() - x.at < 5 * 60 * 1000);
  return live.sort((a, b) => b.at - a.at)[0] ?? null;
}

// An offer that goes takes its bar with it, however it went: a sign-in that turned out to
// have failed, an answer in the toolbar panel, the vault locking.
session.onChanged.addListener((changes) => {
  const change = changes.pendingSave;
  if (!change) return;
  const now = new Set(((change.newValue as PendingSave[] | undefined) ?? []).map((p) => p.tabId));
  const gone = new Set(((change.oldValue as PendingSave[] | undefined) ?? []).map((p) => p.tabId).filter((id) => !now.has(id)));
  for (const tabId of gone) void send(tabId, 0, { t: "hideSave" });
});

async function setPending(tabId: number, frameId: number | null, offer: SaveOffer | null, submittedKind = "signin") {
  const list = (((await session.get("pendingSave")).pendingSave as PendingSave[]) ?? []).filter((x) => x.tabId !== tabId || (frameId !== null && x.frameId !== frameId));
  if (offer && frameId !== null) list.push({ tabId, frameId, offer, submittedKind, at: Date.now() });
  await session.set({ pendingSave: list });
}

/** Whose offers count: the top page, and frames on the top page's own origin. A frame from
 *  anywhere else has no business putting a question on someone else's page. */
async function mayOffer(sender: chrome.runtime.MessageSender): Promise<boolean> {
  const tabId = sender.tab?.id;
  const origin = senderOrigin(sender);
  if (tabId === undefined || !origin || origin === "null") return false;
  if ((sender.frameId ?? 0) === 0) return true;
  const top = (await frames(tabId)).find((f) => f.frameId === 0);
  return !!top && originOf(top.url) === origin;
}

function senderOrigin(sender: chrome.runtime.MessageSender): string {
  return (sender as { origin?: string }).origin ?? originOf(sender.url ?? "");
}

async function typedUsers(): Promise<Record<string, TypedUser>> {
  return ((await session.get("typedUsers")).typedUsers as Record<string, TypedUser>) ?? {};
}

/** The username step of a sign-in spread over two pages. Kept per tab, session only. */
async function rememberTyped(tabId: number, username: string, url: string | undefined, box?: string) {
  if (!client?.unlocked) return;
  const typed = await typedUsers();
  const known = box && url && savedHere(url) ? cleanBoxes({ username: box }).username : undefined;
  typed[String(tabId)] = { username, host: hostOf(url ?? "") ?? "", at: Date.now(), ...(known ? { box: known, site: new URL(url!).host } : {}) };
  await session.set({ typedUsers: typed });
}

/** The vault's own pages on our server, where the vault password, Secret Key and PINs are
 *  typed. Those are never offered as a login to save. Promptly's ordinary sign-in still is. */
function isOwnVaultPage(url: string | undefined): boolean {
  if (!url || !serverUrl) return false;
  try {
    const u = new URL(url);
    return u.origin === new URL(serverUrl).origin && /^\/passwords(\/|$)/.test(u.pathname);
  } catch {
    return false;
  }
}

/** The username step before this page, if it's recent and was on this site. */
async function typedBefore(tabId: number, url: string): Promise<TypedUser | undefined> {
  const typed = (await typedUsers())[String(tabId)];
  const host = hostOf(url) ?? "";
  return typed && Date.now() - typed.at < TYPED_USER_MS && (typed.host === host || sameSite(typed.host, host)) ? typed : undefined;
}

async function onCaptured(tabId: number, sender: chrome.runtime.MessageSender, c: Extract<ContentRequest, { t: "captured" }>["capture"], lesson?: Lesson) {
  if (!client?.unlocked || !(await mayOffer(sender))) return;
  if (isOwnVaultPage(sender.url ?? c.url)) return;
  if ((sender.frameId ?? 0) === 0 && sender.url && !c.newPassword) await learnFrom(tabId, sender.url, c, lesson);
  if (lesson) return;
  await noteSignIn(tabId, sender.url ?? c.url, c);
  const s = await extSettings();
  // Where it came from is the browser's word, not the message's.
  const url = sender.url ?? c.url;
  c.url = url;
  c.host = hostOf(url) ?? c.host;
  if (!c.username) c.username = (await typedBefore(tabId, url))?.username;
  const known = matchItems(loginItems(), url).map(({ item, kind }) => ({
    kind,
    id: item.id,
    username: item.body.username,
    password: item.body.password,
    pendingPassword: item.body.pendingPassword,
    unconfirmed: item.body.tags?.includes(UNCONFIRMED_TAG),
  }));
  const exact = known.filter((k) => k.kind === "host" || k.kind === "exact");
  const looser = known.filter((k) => k.kind !== "host" && k.kind !== "exact");
  const offer = decideOffer(c as Parameters<typeof decideOffer>[0], exact, s.neverHosts, looser);
  await setPending(tabId, sender.frameId ?? 0, offer, c.kind);
  if (!offer) return;
  // If the page has moved on already, its "hello" came too soon to know about this.
  const tab = await ext.tabs.get(tabId).catch(() => null);
  if (tab?.url && tab.url !== url) await send(tabId, 0, { t: "showSave", kind: c.kind });
}

/** Someone signed in, so this is the login last used here, and what went in as the page opened
 *  has been sent: from now on it's a sign-in like any other. */
async function noteSignIn(tabId: number, url: string, c: { username?: string; password?: string }) {
  if (!c.password) return;
  const flows = await getFlows();
  const flow = flows[String(tabId)];
  if (flow?.unsent && client?.get(flow.itemId)?.body.password === c.password) {
    delete flow.unsent;
    await session.set({ flows });
  }
  const username = c.username ?? (await typedBefore(tabId, url))?.username;
  const used = matchesHere(url).filter((m) => isExactKind(m.kind) && m.item.body.password === c.password && (username === undefined || (m.item.body.username ?? "") === username));
  if (used.length === 1) await markUsed(used[0].item.id);
}

async function markUsed(itemId: string) {
  recents[itemId] = Date.now();
  await store.setMeta("recents", recents);
}

// ---- Learning a page from someone signing in on it (D155 to D157) --------------------------

/** The logins a page may be learnt with: this very host and port, in the person's own vault, so
 *  someone who may only fill a shared login can't use this to try out its password. */
function learnable(url: string): { username?: string; password?: string }[] {
  const c = client;
  if (!c?.unlocked) return [];
  return matchesHere(url)
    .filter((m) => isExactKind(m.kind) && c.isOwn(m.item.vaultId) && !m.item.body.reprompt && !m.item.body.tags?.includes(UNCONFIRMED_TAG))
    .map((m) => ({ username: m.item.body.username, password: m.item.body.password }));
}

/** Rules from your own vault only: anyone who can write to a shared vault could plant one, to stop
 *  a site filling or to aim a fill at another box. */
function ownRules(): SiteRule[] {
  const c = client;
  return c?.unlocked ? sites()!.rules.filter((i) => c.isOwn(i.vaultId)).map((i) => i.body.rule!) : [];
}

const learntItems = (host: string): Item[] => (client?.unlocked ? sites()!.rules.filter((i) => i.body.rule!.learnt && i.body.rule!.host === host && client!.isOwn(i.vaultId)) : []);

/** A page someone showed us by hand, or that a pack says to leave alone, isn't one to learn. */
async function mayLearn(url: string): Promise<boolean> {
  if (!learnable(url).length) return false;
  const u = new URL(url);
  const rule = await findRule(u.hostname, u.port);
  return !rule || !!rule.learnt;
}

let learning: Promise<unknown> = Promise.resolve();

/** One at a time: an Enter and a click are two submits. */
function learnFrom(tabId: number, url: string, c: { username?: string; password?: string }, lesson?: Lesson): Promise<void> {
  const run = learning.then(() => learnNow(tabId, url, { username: c.username, password: c.password }, lesson)).catch(() => undefined);
  learning = run;
  return run;
}

async function learnNow(tabId: number, url: string, typed: { username?: string; password?: string }, lesson?: Lesson) {
  if (!savedHere(url)) return;
  const host = new URL(url).host;
  const step = await typedBefore(tabId, url);
  const before = step?.box && step.site === host ? step : undefined;
  if ((!lesson && !before) || !(await mayLearn(url)) || !client?.unlocked) return;
  const boxes = lessonFor(learnable(url), { ...typed, boxes: cleanBoxes(lesson?.boxes), guess: !!lesson?.guess }, before);
  if (!boxes) return;
  const [had, ...spare] = learntItems(host);
  const rule = withLesson(had?.body.rule, host, boxes);
  if (!rule) return;
  if (had) await client.update(had.id, { ...had.body, rule });
  else await client.saveNew(await client.personalVaultId(), newBody("site_rule", `Rule for ${host}`, { rule }));
  // Two devices can each have learnt it.
  for (const i of spare) await client.trashItem(i.id);
  await clearMiss(host);
  void safeSync();
  void tellLearnt(tabId, host);
}

/** Once, on whatever page the sign-in ends up on: the one it was typed in is often gone by now. */
async function tellLearnt(tabId: number, host: string) {
  const text = "Promptly will fill this page next time.";
  if (__TEST_BUILD__) testLog.notices.push(text);
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const url = (await ext.tabs.get(tabId).catch(() => null))?.url ?? "";
    // Another site has nothing to do with it.
    if (!url || !sameHostOrSite(hostOf(url) ?? "", host.replace(/:\d+$/, ""))) return;
    if (await inTime(send<boolean>(tabId, 0, { t: "notice", text }), 1000)) return void send(tabId, 0, { t: "again" });
  }
}

const sameHostOrSite = (a: string, b: string) => a === b || sameSite(a, b);

async function forgetLearnt(tabId: number): Promise<{ ok: boolean }> {
  const url = (await ext.tabs.get(tabId)).url ?? "";
  if (!client?.unlocked || !siteKey(url)) return { ok: false };
  const items = learntItems(new URL(url).host);
  for (const i of items) await client.trashItem(i.id);
  if (items.length) await safeSync();
  await send(tabId, 0, { t: "again" });
  return { ok: items.length > 0 };
}

// Pages neither filling nor learning worked on, for a bug report somebody chooses to write (D159).
// On this device only, under its own key.

const FILL_MISSES = "fill_misses";
const misses = async () => (await client?.getDeviceSealed<Miss[]>(FILL_MISSES).catch(() => null)) ?? [];

async function noteMiss(itemId: string, url: string) {
  if (!matchesHere(url).some((m) => m.item.id === itemId && isExactKind(m.kind))) return;
  await client?.putDeviceSealed(FILL_MISSES, withMiss(await misses(), new URL(url).host)).catch(() => undefined);
}

async function clearMiss(host: string) {
  const list = await misses();
  if (list.some((m) => m.host === host)) await client?.putDeviceSealed(FILL_MISSES, list.filter((m) => m.host !== host)).catch(() => undefined);
}

/** The form's description, with how often filling has failed on this one site. The other sites
 *  are only counted: this text is written to be sent to somebody. */
async function describeForReport(tabId: number): Promise<string | undefined> {
  const text = await send<string>(tabId, 0, { t: "describeForm" });
  if (!text || !client?.unlocked) return text;
  try {
    const host = new URL((await ext.tabs.get(tabId)).url ?? "").host;
    const list = await misses();
    const here = list.find((m) => m.host === host);
    return JSON.stringify({ ...(JSON.parse(text) as object), not_filled: { here: here ? { count: here.count, last: here.last } : null, other_sites: list.length - (here ? 1 : 0) } }, null, 1);
  } catch {
    return text;
  }
}

async function answerSave(tabId: number, answer: "save" | "update" | "never" | "dismiss") {
  const p = await pendingSave(tabId);
  await setPending(tabId, null, null);
  await send(tabId, 0, { t: "hideSave" });
  if (!p || !client?.unlocked) return;
  if (answer === "dismiss") return;
  if (answer === "never") {
    const s = await extSettings();
    await store.setMeta("ext_settings", { ...s, neverHosts: [...new Set([...s.neverHosts, p.offer.host])] });
    return;
  }
  const it = p.offer.itemId ? client.get(p.offer.itemId) : undefined;
  if (it && p.offer.generated === "signup") {
    // The site took the password we saved for it: now it's a login like any other.
    await client.update(it.id, { ...it.body, username: p.offer.username ?? it.body.username, tags: (it.body.tags ?? []).filter((x) => x !== UNCONFIRMED_TAG) });
  } else if (it && p.offer.generated === "change") {
    await client.update(it.id, commitPending(it.body));
  } else if (p.offer.kind === "update" && it) {
    await client.update(it.id, { ...it.body, password: p.offer.password, username: p.offer.username ?? it.body.username });
  } else {
    await client.saveNew(await saveTo(client), newBody("login", p.offer.host.replace(/^www\./, ""), { username: p.offer.username, password: p.offer.password, urls: [{ url: originOf(p.offer.url) }] }));
  }
  const typed = await typedUsers();
  delete typed[String(tabId)];
  await session.set({ typedUsers: typed });
  // They've just signed in with it.
  const saved = it ?? matchesHere(p.offer.url).find((m) => isExactKind(m.kind) && m.item.body.password === p.offer.password && (m.item.body.username ?? "") === (p.offer.username ?? ""))?.item;
  if (saved) await markUsed(saved.id);
  await safeSync();
  const tab = await ext.tabs.get(tabId).catch(() => null);
  updateBadge(tabId, tab?.url);
}

// ---- Generating a password into a page ----------------------------------------------------

/** Saved before it goes on the page, so a failed submit can't lose it. On a change form
 *  it's waiting on an existing login. Otherwise it's a new login, tagged until the site
 *  takes it, and trying again reuses that one rather than leaving a trail of them. */
async function generateInto(tabId: number, frameId: number, url: string, chosen?: string): Promise<boolean> {
  const c = client!;
  const host = hostOf(url);
  const password = generateForSite(host);
  const report = await reportOf(tabId, frameId);
  let target: Item | undefined;
  if (report?.kinds.includes("change-password")) {
    // A new password belongs to this site's own login, never another service's on the domain.
    const list = (await orderedCandidates(tabId, url)).filter((x) => !x.other);
    const id = chosen && list.some((x) => x.id === chosen) ? chosen : list[0]?.id;
    target = id ? c.get(id) : undefined;
    // An item that asks for the vault password isn't changed without it.
    if (target?.body.reprompt) return false;
  }
  // Someone who can't edit a shared login can't change it. They get a login of their own.
  const role = target ? (await c.vaults()).find((v) => v.id === target.vaultId)?.role : undefined;
  if (target && (role === "manage" || role === "edit")) {
    await c.update(target.id, withPending(target.body, password));
  } else {
    const origin = originOf(url);
    const waiting = loginItems().find((i) => i.body.tags?.includes(UNCONFIRMED_TAG) && !i.body.username && (i.body.urls ?? []).some((u) => originOf(u.url) === origin));
    if (waiting) await c.update(waiting.id, { ...waiting.body, password });
    else await c.saveNew(await saveTo(c), newBody("login", host?.replace(/^www\./, "") ?? "New login", { password, urls: url ? [{ url: origin }] : [], tags: [UNCONFIRMED_TAG] }));
  }
  await safeSync();
  await send(tabId, frameId, { t: "fillGenerated", password, origin: originOf(url) });
  return true;
}

// ---- Messages --------------------------------------------------------------------------

function isExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== ext.runtime.id) return false;
  const base = ext.runtime.getURL("");
  return !!sender.url && sender.url.startsWith(base);
}

/** By path: a web accessible page's address has a different id under use_dynamic_url. */
function isOurPage(sender: chrome.runtime.MessageSender, path: string): boolean {
  if (!isExtensionPage(sender)) return false;
  try {
    return new URL(sender.url!).pathname === path;
  } catch {
    return false;
  }
}

/** Popup, full page and side panel: no tab, or a tab showing our own page. Our web
 *  accessible frames live in other pages' tabs, and only get MenuRequest. */
function isTrustedPage(sender: chrome.runtime.MessageSender): boolean {
  return isExtensionPage(sender) && !isOurPage(sender, "/menu.html") && !isOurPage(sender, "/save.html");
}

/** Asks the server once a session, so opening the popup doesn't wait on the network. */
async function previewFlag(): Promise<boolean> {
  const known = (await session.get("preview")).preview;
  if (typeof known === "boolean") return known;
  try {
    if (token && serverUrl) {
      const { preview } = await client!.api.prelogin();
      await session.set({ preview });
      return preview;
    }
  } catch {
    /* offline: stay cautious */
  }
  return true;
}

async function state(): Promise<StateOut> {
  const unlocked = !!client?.unlocked;
  if (unlocked) void refreshDeviceRequests();
  return {
    connected: !!token && !!serverUrl,
    serverUrl,
    hasKit: client ? await client.hasDeviceKit() : false,
    unlocked,
    preview: await previewFlag(),
    onClickOnly: await fillsOnClickOnly(),
    deviceRequests: unlocked ? Number((await session.get("deviceRequests")).deviceRequests ?? 0) : 0,
  };
}

async function handlePage(m: PageRequest): Promise<unknown> {
  await boot();
  await reloading;
  const c = client!;
  switch (m.t) {
    case "state":
      return state();
    case "unlock":
      return unlockWithPassword(c, m.password);
    case "lock":
      await lock();
      return { ok: true };
    // In the app, when somebody else signs in: what this browser has of the last one's vault goes.
    case "forget":
      if (!APP_BUILD) return { ok: false };
      await lock();
      await forget();
      kinSay({ what: "forgot" });
      return { ok: true };
    case "vaultNames":
      if (!APP_BUILD || !c.unlocked) return [];
      return Promise.all((await c.vaults()).filter((v) => !v.hidden).map(async (v) => ({ id: v.id, name: v.displayName, mine: await c.onlyMine(v.id), own: v.id === (await c.personalVaultId()), writes: v.role === "manage" || v.role === "edit" })));
    case "session": {
      const s = await session.get(["unlock", "vaultSession"]);
      return { unlock: s.unlock ?? null, session: s.vaultSession ?? null };
    }
    case "list": {
      if (!c.unlocked) return [];
      await touchLockTimer();
      const common = new Set(["login", "card", "identity", "note"]);
      return c
        .search(m.query ?? "")
        .filter((i) => (m.favorite ? i.body.favorite : true) && (m.totp ? !!i.body.totp?.secret && c.canReveal(i.vaultId) : true))
        .filter((i) => (m.kind === undefined ? true : m.kind === "other" ? !common.has(i.body.kind) : i.body.kind === m.kind))
        .filter((i) => !i.body.archived)
        .slice(0, 200)
        .map((i) => ({ id: i.id, title: i.body.title, username: i.body.username ?? "", kind: i.body.kind, hasTotp: !!i.body.totp?.secret && c.canReveal(i.vaultId), reprompt: !!i.body.reprompt, favorite: !!i.body.favorite }));
    }
    case "counts": {
      const n = { login: 0, card: 0, identity: 0, note: 0, other: 0, codes: 0, favorites: 0, bookmarks: 0 };
      if (!c.unlocked) return n;
      for (const i of c.allItems()) {
        if (i.body.archived) continue;
        if (i.body.kind === "login" || i.body.kind === "card" || i.body.kind === "identity" || i.body.kind === "note") n[i.body.kind]++;
        else n.other++;
        if (i.body.totp?.secret && c.canReveal(i.vaultId)) n.codes++;
        if (i.body.favorite) n.favorites++;
      }
      return n;
    }
    case "secretField": {
      const it = c.unlocked ? c.get(m.id) : undefined;
      if (!it) return {};
      if (m.field === "username") return { value: it.body.username };
      // The same gates as showing the item: nothing for a fill-only member, and nothing until
      // the vault password's been asked for again on an item that wants it.
      if (!c.canReveal(it.vaultId)) return { reason: "fill-only" };
      if (it.body.reprompt && !m.reprompted) return { reason: "reprompt" };
      await touchLockTimer();
      return { value: it.body.password };
    }
    case "bookmarkTree": {
      if (!c.unlocked) return [];
      return (await new VaultBookmarks(c, await marksIn(c)).read()).filter(validItem);
    }
    case "openBookmark": {
      const it = c.unlocked ? c.get(m.id) : undefined;
      const url = it?.body.kind === "bookmark" && it.vaultId === (await marksIn(c)) ? it.body.bookmark?.url : undefined;
      // A folder has no address, and the sync's rule on what's an address applies here too.
      if (!url || !syncableUrl(url)) return { ok: false };
      await ext.tabs.create({ url });
      return { ok: true };
    }
    case "frontTab":
      return frontTab(m.url);
    case "matches": {
      const tab = await ext.tabs.get(m.tabId);
      const url = m.url ?? tab.url ?? "";
      if (!c.unlocked) return { url, candidates: [], site: siteName(url), lookalike: null };
      await touchLockTimer();
      return { url, ...pageRows(await orderedCandidates(m.tabId, url), url) };
    }
    case "item":
      return c.unlocked ? (c.get(m.id)?.body ?? null) : null;
    case "totp": {
      const it = c.unlocked ? c.get(m.id) : undefined;
      if (!it?.body.totp) return null;
      // The same gates as showing the item: no code for a fill-only member, and none
      // until the vault password's been asked for again on an item that wants it.
      if (!c.canReveal(it.vaultId)) return null;
      if (it.body.reprompt && !m.reprompted) return null;
      return { code: await totpCode(it.body.totp), period: it.body.totp.steam ? 30 : it.body.totp.period ?? 30 };
    }
    case "fill":
      return fill(m.tabId, m.itemId, m);
    case "mailForTab":
      return c.unlocked ? mailRowsForTab(m.tabId) : { mail: [], otherMail: [] };
    case "mailCodeFill":
      return c.unlocked ? mailCodeFromPopup(m.tabId, m.id) : { ok: false };
    case "mailLinkOpen":
      return c.unlocked ? mailLinkFromPopup(m.tabId, m.id, m.confirmed === true) : { ok: false };
    case "addLogin": {
      const it = await c.saveNew(await saveTo(c), newBody("login", m.title, { username: m.username, password: m.password, urls: m.url ? [{ url: m.url }] : [] }));
      await safeSync();
      return { id: it.id };
    }
    case "check":
      return c.checkPassword(m.password);
    case "sync":
      // A page changed the offline copy we share: re-read it, then talk to the server.
      if (c.unlocked) {
        reloading = reloading.then(() => c.reload()).catch(() => undefined);
        await reloading;
      }
      await safeSync();
      return { ok: true };
    case "setAccess":
      await setSiteAccess(m.onClickOnly);
      return { ok: true, onClickOnly: await fillsOnClickOnly() };
    case "unlockWithSecret": {
      const secret = fromB64u(m.secret);
      const locksBefore = locks;
      const r = await c.unlockWithSecret(secret);
      await saveSecret(secret, c.api.session, locksBefore);
      startKeepAlive(true);
      await touchLockTimer();
      updateBadgeAll();
      return { offline: r.offline };
    }
    case "extSettings": {
      const s = await extSettings();
      const pin = await unlockPin.status();
      return { onClickOnly: await fillsOnClickOnly(), mailCodes: s.mailCodes, fillOnOpen: s.fillOnOpen, fillOnOpenHome: s.fillOnOpenHome, pin: pin.has, pinShort: pin.short, clipCheck: await canCheckClipboard() };
    }
    case "appDetails": {
      // The app's browser, for a form its agent is filling in: it gets titles, and never what is
      // in one. Which one, and whether at all, the person has said in the app.
      if (!APP_BUILD) throw new Error("Only in the Promptly app");
      if (!c.unlocked) return m.itemId ? { ok: false, reason: "locked" } : { locked: true, people: [] };
      if (!m.itemId) return { locked: false, people: sitelessRows(["identity"]).map(({ id, title, username }) => ({ id, title, name: username })) };
      if (c.get(m.itemId)?.body.kind !== "identity") return { ok: false, reason: "no-fields" };
      const at = (await ext.tabs.query({})).filter((t) => t.url === m.url && t.id !== undefined);
      let done: FillOutcome = { ok: false, reason: "no-fields" };
      for (const t of at) {
        const r = await fill(t.id!, m.itemId, { confirmCard: true, details: true });
        if (r.ok || !done.ok) done = r;
      }
      return done;
    }
    case "lockChoice":
      return lockChoice();
    case "setLockChoice": {
      if (!validLockWhen(m.when) || typeof m.onSleep !== "boolean") throw new Error("That isn't a setting.");
      // Keep the secret first: if that can't be done, nothing has changed.
      await keepSecretIfChosen(m.when);
      await store.setMeta(LOCK_CHOICE, { when: m.when, onSleep: m.onSleep });
      kinSay({ what: "choice", choice: { when: m.when, onSleep: m.onSleep } });
      if (c.unlocked) await touchLockTimer();
      return lockChoice();
    }
    case "bookmarkState":
      return bookmarkStateForScreen();
    case "bookmarkSyncNow":
      if (c.unlocked) {
        await safeSync();
        await runBookmarks();
      }
      return bookmarkStateForScreen();
    case "setBookmarks": {
      if (!m.on) {
        // What's in the vault stays. Turning it on again is a fresh merge, which only adds, apart
        // from taking away what was deleted in another browser since.
        await store.setMeta("bookmark_sync", { on: false });
        await store.setMeta("bookmark_base", {});
        await store.setMeta("bookmark_keep", false);
        return { ok: true };
      }
      // A permission just given can take a moment to reach a service worker.
      for (let i = 0; i < 20 && !ext.bookmarks; i++) await new Promise((r) => setTimeout(r, 100));
      if (!ext.bookmarks) return { ok: false, error: "The browser hasn't made bookmarks available yet. Try again in a moment." };
      listenToBookmarks();
      await store.setMeta("bookmark_sync", { on: true });
      await store.setMeta("bookmark_base", {});
      if (c.unlocked) {
        await safeSync();
        await runBookmarks();
      }
      return { ok: true };
    }
    case "bookmarkAnswer": {
      const state = await bookmarkState();
      if (!state.held) return { ok: false };
      if (m.go) {
        // For the number they were shown. If it's grown since, it asks again.
        await store.setMeta("bookmark_sync", { ...state, held: undefined });
        await runBookmarks(state.held.fromBrowser + state.held.fromVault);
        return { ok: true };
      }
      // No: nothing goes. Starting the comparison again brings each side's back to the other.
      await store.setMeta("bookmark_base", {});
      await store.setMeta("bookmark_keep", true);
      await store.setMeta("bookmark_sync", { on: true });
      await runBookmarks();
      return { ok: true };
    }
    case "bookmarkExport": {
      if (!ext.bookmarks) return null;
      return bookmarksHtml(await new BrowserBookmarks().read());
    }
    case "setMailCodes":
      await store.setMeta("ext_settings", { ...(await store.getMeta<object>("ext_settings")), mailCodes: m.on });
      return { ok: true };
    case "setFillOnOpen":
      await setFillChoice(m);
      kinSay({ what: "choice", fill: { on: m.on, home: m.home } });
      return { ok: true };
    case "setPin": {
      if (m.pin === null) {
        await unlockPin.clear();
        return { ok: true };
      }
      const { unlock } = await session.get("unlock");
      if (!unlock) throw new Error("Unlock first");
      await unlockPin.set(m.pin, fromB64u(unlock as string));
      return { ok: true };
    }
    case "helloState": {
      const h = APP_BUILD ? await nativeHelloStatus() : { available: false, enabled: false };
      const on = h.enabled && (await store.getMeta<boolean>("hello_enabled")) === true;
      return { available: h.available, on, offer: h.available && !on && c.unlocked && !(await store.getMeta<boolean>(HELLO_LATER)) };
    }
    case "helloSet": {
      if (!m.on) await nativeHello().disable();
      else {
        const { unlock } = await session.get("unlock");
        if (!unlock) throw new Error("Unlock first");
        const secret = fromB64u(unlock as string);
        await nativeHello().enable(secret).finally(() => secret.fill(0));
      }
      await store.setMeta("hello_enabled", m.on);
      kinSay({ what: "hello", on: m.on });
      return { ok: true };
    }
    case "helloLater":
      await store.setMeta(HELLO_LATER, true);
      return { ok: true };
    case "helloUnlock":
      return { ok: await unlockWithHello(c) };
    case "pinUnlock": {
      // One try at a time, each counted before it's checked (unlockpin.ts).
      const secret = await unlockPin.open(String(m.pin ?? ""));
      const locksBefore = locks;
      await c.unlockWithSecret(secret);
      await saveSecret(secret, c.api.session, locksBefore);
      startKeepAlive(true);
      await touchLockTimer();
      updateBadgeAll();
      return { ok: true };
    }
    case "scanTabQr": {
      // Only of what's showing, only when asked, and it goes nowhere.
      const shot = await ext.tabs.captureVisibleTab(m.windowId ?? (undefined as unknown as number), { format: "png" });
      const bitmap = await createImageBitmap(await (await fetch(shot)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const g = canvas.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(bitmap, 0, 0);
      const img = g.getImageData(0, 0, bitmap.width, bitmap.height);
      return { uri: jsQR(img.data, img.width, img.height)?.data ?? null };
    }
    case "addTotp": {
      const totp = parseOtpauth(m.uri);
      if (!totp) throw new Error("That QR code isn't for one-time codes.");
      if (m.itemId) {
        const item = c.get(m.itemId);
        if (!item) throw new Error("Unknown item");
        const before = item.body.totp;
        // A QR on a page shouldn't quietly take the place of the code someone relies on.
        if (before?.secret && before.secret !== totp.secret && !m.replace) return { ok: false, replaces: item.body.title };
        const kept = before?.secret && before.secret !== totp.secret ? [{ name: `Earlier setup key (replaced ${new Date().toISOString().slice(0, 10)})`, value: before.secret, type: "hidden" as const }] : [];
        await c.update(m.itemId, { ...item.body, totp, fields: [...(item.body.fields ?? []), ...kept] });
      } else {
        await c.saveNew(await saveTo(c), newBody("totp", m.title, { totp, urls: m.url ? [{ url: m.url }] : [] }));
      }
      await safeSync();
      return { ok: true };
    }
    case "learntHere": {
      const url = (await ext.tabs.get(m.tabId)).url ?? "";
      return { learnt: !!siteKey(url) && learntItems(new URL(url).host).length > 0 };
    }
    case "forgetLearnt":
      return forgetLearnt(m.tabId);
    case "teach":
      await ensureContent(m.tabId);
      await send(m.tabId, 0, { t: "teachStart" });
      return { ok: true };
    case "reportForm":
      await ensureContent(m.tabId);
      return describeForReport(m.tabId);
    case "connected":
      await store.setMeta("server_url", m.serverUrl);
      await store.setMeta("device_token", m.token);
      await store.setMeta("device_id", m.deviceId);
      await store.setMeta("user_id", m.userId);
      booted = null;
      await boot();
      await applySiteAccess().catch(() => undefined);
      return { ok: true };
    case "activity":
      // Someone's using an open vault page: same as using the popup.
      if (c.unlocked) await touchLockTimer();
      return { ok: true };
    case "generate":
      if (m.mode === "passphrase") return { password: generatePassphrase() };
      if (m.mode === "pin") return { password: generatePin() };
      if (m.mode === "username") return { password: generateUsername() };
      return { password: generateForSite(m.host) };
    case "plusBase":
      return { email: mostUsedEmail() };
    case "aliasDomains":
      return c.unlocked ? aliasApi(c.api).domains().catch(() => []) : [];
    case "aliasNew":
      return c.unlocked ? aliasInto(m.tabId, m.domainId, m.custom) : { ok: false, reason: "locked" };
    case "plusAddress": {
      const base = m.host ? baseDomain(m.host) : null;
      try {
        return { address: plusAddress(m.email, base?.split(".")[0] ?? "") };
      } catch {
        return { address: null };
      }
    }
    case "clipWatch": {
      const seconds = (await vaultSettings()).clipboardSeconds;
      await watchClipboard(m.text, seconds);
      return { ok: true, seconds };
    }
    case "clipClear":
      await clearClipboardIfOurs();
      return { ok: true };
    case "saveOfferFor": {
      const p = await pendingSave(m.tabId);
      return p ? { kind: p.offer.kind, username: p.offer.username ?? "", host: p.offer.host } : null;
    }
    case "saveAnswerFor":
      await answerSave(m.tabId, m.answer);
      return { ok: true };
    case "handoffFor":
      return handoffFor(m.tabId);
  }
}

/** A new alias on your own domain for the sign-up on this tab: saved as the username of
 *  the login being made here (the same tagged login a generated password goes into),
 *  and filled into the page's email or username box. Only the top page's own frames
 *  get it: an address isn't a secret, but a third party's frame has no use for it. */
async function aliasInto(tabId: number, domainId?: string, custom?: string): Promise<{ ok: boolean; address?: string; filled?: boolean; reason?: string }> {
  const c = client!;
  const api = aliasApi(c.api);
  const domains = await api.domains();
  const d = domains.find((x) => x.id === domainId) ?? domains.find((x) => x.status === "ok") ?? domains[0];
  if (!d) return { ok: false, reason: "no-domain" };
  const tab = await ext.tabs.get(tabId);
  const url = tab.url ?? "";
  const origin = originOf(url);
  const host = hostOf(url);
  const waiting = loginItems().find((i) => i.body.tags?.includes(UNCONFIRMED_TAG) && (i.body.urls ?? []).some((u) => originOf(u.url) === origin));
  const alias = await api.make(d.id, aliasWord(d.word_style, { url, custom }), waiting?.id ?? null);
  if (waiting) {
    await c.update(waiting.id, { ...waiting.body, username: alias.address });
  } else {
    const made = await c.saveNew(await saveTo(c), newBody("login", host?.replace(/^www\./, "") ?? "New login", { username: alias.address, urls: url ? [{ url: origin }] : [], tags: [UNCONFIRMED_TAG] }));
    await api.edit(alias.id, { item_id: made.id }).catch(() => undefined);
  }
  await safeSync();
  for (const { f, report } of await reportedFrames(tabId)) {
    if (report.origin !== origin || !report.roles.some((r) => r === "email" || r === "username")) continue;
    const out = await inTime(send<{ filled: string[] }>(tabId, f.frameId, { t: "doFill", values: { username: alias.address }, origin: report.origin }, f.documentId), 5000);
    if (out?.filled.length) return { ok: true, address: alias.address, filled: true };
  }
  return { ok: true, address: alias.address, filled: false };
}

/** Where a plus-address starts from: the address this person signs up with most. */
function mostUsedEmail(): string | null {
  const counts = new Map<string, number>();
  for (const i of loginItems()) {
    const u = i.body.username;
    if (u?.includes("@")) counts.set(u, (counts.get(u) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [email, n] of counts) if (!best || n > (counts.get(best) ?? 0)) best = email;
  return best;
}

async function handleContent(m: ContentRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  await boot();
  await reloading;
  const tabId = sender.tab?.id;
  if (tabId === undefined) return null;
  switch (m.t) {
    case "pageReport":
      frameReports.set(`${tabId}:${sender.frameId ?? 0}`, m.report);
      if (__TEST_BUILD__) testLog.reportCount[tabId] = (testLog.reportCount[tabId] ?? 0) + 1;
      if (senderOrigin(sender) !== "null") await maybeFillOnOpen(tabId, sender, m.report);
      {
        const flow = (await getFlows())[String(tabId)];
        if (flow && !flow.unsent) scheduleCodeStep(tabId);
      }
      return null;
    case "menuUp": {
      // A box in a frame too small for a menu (D137): the frame around it draws one.
      const fid = sender.frameId ?? 0;
      if (fid === 0 || (await fillsOnClickOnly())) return false;
      const list = await frames(tabId);
      const me = list.find((x) => x.frameId === fid);
      const parent = me && me.parentFrameId >= 0 ? list.find((x) => x.frameId === me.parentFrameId) : undefined;
      if (!me || !parent) return false;
      const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(-100_000, Math.min(100_000, v)) : 0);
      const rect = { left: n(m.rect?.left), top: n(m.rect?.top), right: n(m.rect?.right), bottom: n(m.rect?.bottom) };
      // The frame the box is in: the sender, unless a frame in between is passing it up,
      // and then only a frame that's really inside the sender.
      let source: FrameRefLike = { frameId: fid, documentId: (sender as unknown as { documentId?: string }).documentId };
      if (m.source && Number.isInteger(m.source.frameId) && m.source.frameId !== fid) {
        let up = list.find((x) => x.frameId === m.source!.frameId);
        let inside = false;
        for (let i = 0; i < 12 && up && up.parentFrameId >= 0; i++) {
          if (up.parentFrameId === fid) {
            inside = true;
            break;
          }
          up = list.find((x) => x.frameId === up!.parentFrameId);
        }
        if (!inside) return false;
        source = { frameId: m.source.frameId, documentId: m.source.documentId };
      }
      const out = await inTime(send<{ token?: string } | boolean>(tabId, parent.frameId, { t: "openMenuFor", child: fid, rect, source }, parent.documentId), 2500);
      return out === true || (!!out && typeof out === "object" && typeof out.token === "string");
    }
    case "menuUpClose": {
      const from = sender.frameId ?? 0;
      if (from === 0) return null;
      for (const x of await frames(tabId)) if (x.frameId !== from) void send(tabId, x.frameId, { t: "closeMenuFor", from }, x.documentId);
      return null;
    }
    case "hello": {
      const host = hostOf(m.url) ?? "";
      const rule = await findRule(host, new URL(m.url).port);
      const pending = await pendingSave(tabId);
      const top = (sender.frameId ?? 0) === 0;
      // No menu on the vault's own pages: nothing of ours belongs in its vault password,
      // Secret Key or PIN boxes, and a menu there sits over the page's own buttons.
      const ownVault = isOwnVaultPage(sender.url ?? m.url);
      const here = top && !ownVault && !!sender.url && savedHere(sender.url);
      return { ...(here ? { learn: await mayLearn(sender.url!), fills: await fillsHere(tabId, sender.url!, (sender as { documentId?: string }).documentId) } : {}), rule, pendingSave: !!pending && top, submittedKind: pending?.submittedKind, unlocked: !!client?.unlocked, inlineMenu: !ownVault && !(await fillsOnClickOnly()) };
    }
    case "captured":
      await onCaptured(tabId, sender, m.capture, m.lesson);
      return null;
    case "capturedUser":
      if ((await mayOffer(sender)) && !isOwnVaultPage(sender.url)) await rememberTyped(tabId, m.username, sender.url, (sender.frameId ?? 0) === 0 ? m.box : undefined);
      return null;
    case "submitFailed":
      await setPending(tabId, sender.frameId ?? 0, null);
      return null;
    case "teachResult":
      if (client?.unlocked) {
        // Taught again: the new one takes the old one's place.
        const c = client;
        const had = sites()!.rules.find((i) => i.body.rule!.host === m.rule.host && c.isOwn(i.vaultId));
        if (had) await c.update(had.id, { ...had.body, rule: m.rule as SiteRule });
        else await c.saveNew(await c.personalVaultId(), newBody("site_rule", `Rule for ${m.rule.host}`, { rule: m.rule as SiteRule }));
        await clearMiss(m.rule.host);
        await safeSync();
      }
      return null;
  }
}

// ---- The signed rules pack (plan 6.5) -----------------------------------------------------

let packRules: SiteRule[] | null = null;

/** Verifies a pack against the pinned key. Nothing here runs: rules are CSS selectors for
 *  a page's boxes, and those boxes still pass the same fill guard. */
async function loadPack(packBytes: Uint8Array, signature: string): Promise<SiteRule[]> {
  const key = packPublicKey();
  if (!key) throw new Error("No key");
  const seen = (await store.getMeta<number>("rules_pack_version")) ?? 0;
  const pack = openSignedPack({ pack: b64u(packBytes), signature }, fromB64u(key), seen);
  await store.setMeta("rules_pack_version", pack.version);
  return pack.rules;
}

/** Comes with the extension and with nothing else. Any failure, including a release build
 *  with no key yet, means no pack, and there's nothing to tell anyone. */
async function shippedPack(): Promise<SiteRule[]> {
  if (packRules) return packRules;
  try {
    const [bytes, signature] = await Promise.all([
      fetch(ext.runtime.getURL("rules/pack.json")).then((r) => r.arrayBuffer()),
      fetch(ext.runtime.getURL("rules/pack.sig")).then((r) => r.text()),
    ]);
    packRules = await loadPack(new Uint8Array(bytes), signature.trim());
  } catch {
    packRules = [];
  }
  return packRules;
}

/** The person's own taught rule wins over anything in the pack. */
async function findRule(host: string, port: string): Promise<SiteRule | null> {
  const taught = ruleForHost(ownRules(), host, port);
  if (taught) return taught;
  return ruleForHost(await shippedPack(), host);
}

const PIN_ALARM = "pin-expire";

/** The unlock PIN's record lives in session storage, under "pin". */
const unlockPin = new UnlockPin({
  get: async () => (await session.get("pin")).pin as PinRecord | undefined,
  set: (r) => session.set({ pin: r }),
  remove: () => session.remove("pin"),
});

/** The vault password, typed in the panel or in the passkey window. A wrong one throws. */
async function unlockWithPassword(c: VaultClient, password: string): Promise<{ offline?: boolean }> {
  const locksBefore = locks;
  const r = await c.unlock(password, undefined, { keepSecret: true });
  await saveSecret(r.secret!, c.api.session, locksBefore);
  startKeepAlive(true);
  await touchLockTimer();
  updateBadgeAll();
  return { offline: r.offline };
}

/** Asked once after an unlock, and not again if they'd rather not. Settings still has it. */
const HELLO_LATER = "hello_later";

/** False if they said no to Windows. A saved secret that no longer fits is thrown away. */
async function unlockWithHello(c: VaultClient): Promise<boolean> {
  const secret = await nativeHello().unlock();
  if (!secret) return false;
  const locksBefore = locks;
  try {
    await c.unlockWithSecret(secret);
  } catch (e) {
    if (e instanceof WrongPasswordError) {
      await nativeHello().disable().catch(() => undefined);
      await store.setMeta("hello_enabled", false);
      throw new Error(`Your vault password has changed since. Type it once, and then turn ${HELLO} on again.`);
    }
    throw e;
  }
  await saveSecret(secret, c.api.session, locksBefore);
  secret.fill(0);
  startKeepAlive(true);
  await touchLockTimer();
  updateBadgeAll();
  return true;
}

/** For a passkey: one answer to Windows is the proof, and opens the vault if it's locked. */
const helloGuard = {
  state: async () => {
    const h = await nativeHelloStatus();
    return { available: h.available, unlocks: h.enabled && (await store.getMeta<boolean>("hello_enabled")) === true };
  },
  verify: async (message: string) => (await toApp<{ ok: boolean }>({ t: "app:hello", do: "verify", message })).ok,
  unlock: () => unlockWithHello(client!),
};

/** What the desktop app says, through its page (bridge.ts). */
async function handleApp(m: FromApp): Promise<unknown> {
  await boot();
  if (m.t === "appReady") {
    updateBadgeAll();
    await adoptKin();
  }
  if (m.t === "vaultScope") {
    await setScope(store, m.scope);
    updateBadgeAll();
    void runBookmarks();
  }
  if (m.t === "kinAsk") await toApp({ t: "app:kin-here", id: m.id, kin: await giveKin() });
  if (m.t === "kinNews") await hearKin(m.from, m.news);
  if (m.t === "pcLocked" && (await locksOnSleep())) await lock();
  if (m.t === "appCommand") {
    const tab = await frontTab(m.url);
    if (tab) await runCommand(m.command, tab);
  }
  return { ok: true };
}

/** A login for a site the app is booking at (applogin.ts). */
async function handleAppLogin(m: AppLoginRequest): Promise<unknown> {
  await boot();
  await reloading;
  const c = client;
  if (c?.unlocked) await touchLockTimer();
  return answerAppLogin(m, {
    connected: !!token,
    unlocked: !!c?.unlocked,
    matches: (url) => matchItems(loginItems(), url, recents),
    canReveal,
    code: async (item) => (item.body.totp?.secret ? totpCode(item.body.totp) : null),
    unconfirmed: UNCONFIRMED_TAG,
  });
}

// ---- The other profiles' copies of this (kin.ts) ------------------------------------------

async function fillChoice(): Promise<FillChoice> {
  const s = await extSettings();
  return { on: s.fillOnOpen, home: s.fillOnOpenHome };
}

async function giveKin(): Promise<Given | null> {
  const kin = client ? await packKin(client, store) : null;
  if (!kin) return null;
  const { unlock } = await session.get("unlock");
  return { ...kin, unlock: (unlock as string) ?? null, lock: await lockChoice(), fill: await fillChoice(), hello: (await store.getMeta<boolean>("hello_enabled")) === true };
}

/** One at a time: two would each write half of it. */
let adopting: Promise<void> = Promise.resolve();
function adoptKin(from?: number): Promise<void> {
  adopting = adopting.then(async () => {
    // Locked while the answer was on its way: then what it brings is no longer to be opened.
    const locksBefore = locks;
    const said = await askKin(from).catch(() => null);
    if (!said) return;
    await setScope(store, said.scope);
    if (said.kin) await takeGiven(said.kin, locksBefore);
  }).catch(() => undefined);
  return adopting;
}

async function takeGiven(kin: Given, locksBefore: number): Promise<void> {
  if (token !== kin.token || userId !== kin.userId || serverUrl !== kin.serverUrl) {
    if (client?.unlocked) {
      await lock(true);
      // This one is our own.
      locksBefore++;
    }
    const mine = scoped();
    if (await takeKin(client!, store, kin)) {
      // Asked and answered in the copy this came from.
      await store.setMeta("access_asked", true);
      await setScope(store, mine);
      booted = null;
      await boot();
      await applySiteAccess().catch(() => undefined);
      // A vault page that's open here starts over.
      ext.runtime.sendMessage({ t: "locked" }).catch(() => undefined);
    }
  }
  await store.setMeta(LOCK_CHOICE, kin.lock);
  await setFillChoice(kin.fill);
  await store.setMeta("hello_enabled", kin.hello);
  if (!kin.unlock || client?.unlocked || locks !== locksBefore) return;
  const secret = fromB64u(kin.unlock);
  await client!.unlockWithSecret(secret);
  await saveSecret(secret, client!.api.session, locksBefore, true);
  secret.fill(0);
  startKeepAlive(true);
  await touchLockTimer(true);
  updateBadgeAll();
  void runBookmarks();
}

async function hearKin(from: number, news: News): Promise<void> {
  if (news.what === "open") await adoptKin(from);
  if (news.what === "locked") await lock(true);
  if (news.what === "used" && client?.unlocked) await touchLockTimer(true);
  if (news.what === "choice" && validLockWhen(news.choice?.when)) {
    await keepSecretIfChosen(news.choice.when);
    await store.setMeta(LOCK_CHOICE, { when: news.choice.when, onSleep: news.choice.onSleep !== false });
    if (client?.unlocked) await touchLockTimer(true);
  }
  if (news.what === "choice") await setFillChoice(news.fill);
  if (news.what === "hello") await store.setMeta("hello_enabled", news.on === true);
  if (news.what === "forgot") {
    await lock(true);
    await forget();
  }
}

/** What this browser has of the vault goes. Which vaults the profile offers were that vault's. */
async function forget(): Promise<void> {
  const { many, first } = scoped();
  await store.clear();
  await setScope(store, { many, first });
  tabsKeyGiven = null;
  await toApp({ t: "app:tabs-key", key: null }).catch(() => undefined);
  booted = null;
  await boot();
}

/** Is this the person? For a passkey prompt that has to say so to a site. Five wrong PINs
 *  wipe it, as they do at the unlock screen, and a vault password has no such limit. */
async function isThePerson(c: VaultClient, typed: string): Promise<boolean> {
  if (await c.checkPassword(typed)) return true;
  return unlockPin.check(typed);
}

async function fetchMailCodes(): Promise<MailCode[]> {
  try {
    return await client!.api.request<MailCode[]>("GET", "/mail/codes");
  } catch {
    return [];
  }
}

/** Does this mail belong to this page? A code from anyone else, on any page, stays out of
 *  the menu altogether: one click would hand another site's code to whoever asked. */
function mailBelongsHere(found: MailCode, url: string): boolean {
  const [ranked] = rankMailCodes([found], url, savedDomainsOf(client!.allItems()));
  return ranked.matches;
}

const linkHostOf = (link: string | null) => hostOf(link ?? "");

/** The frames of a tab that have fields, with what each reports. */
async function reportedFrames(tabId: number) {
  await ensureContent(tabId);
  const list = await frames(tabId);
  const asked = await Promise.all(list.map(async (f) => ({ f, report: await inTime(send<PageReport>(tabId, f.frameId, { t: "report", fresh: true }, f.documentId), REPORT_MS) })));
  return asked
    .filter(({ f, report }) => report && report.fieldCount > 0 && report.origin !== "null" && report.origin === originOf(report.url || f.url))
    .map(({ f, report }) => ({ f, report: report!, url: report!.url || f.url }));
}

/** The toolbar's rows. A page can't cover the toolbar, so this is the way in on Firefox, whose
 *  menu on the page doesn't fill, and in on-click mode. Each frame is judged by its own address. */
async function mailRowsForTab(tabId: number): Promise<{ mail: unknown[]; otherMail: string[] }> {
  const rows = new Map<string, { id: string; code: string | null }>();
  const others = new Set<string>();
  for (const { report, url } of await reportedFrames(tabId)) {
    const { mail, otherMail } = await mailRows(report.kinds ?? [], url);
    for (const row of mail as { id: string; code: string | null }[]) {
      const had = rows.get(row.id);
      if (!had || (!had.code && row.code)) rows.set(row.id, row);
    }
    for (const d of otherMail) others.add(d);
  }
  return { mail: [...rows.values()], otherMail: [...others] };
}

/** The code goes only to a frame the sender belongs to, and that has a box for it. */
async function mailCodeFromPopup(tabId: number, id: string): Promise<{ ok: boolean; reason?: string }> {
  if (!(await extSettings()).mailCodes) return { ok: false };
  const found = (await fetchMailCodes()).find((x) => x.id === id);
  if (!found?.code) return { ok: false, reason: "gone" };
  for (const { f, report, url } of await reportedFrames(tabId)) {
    if (!report.roles.includes("otp") || !mailBelongsHere(found, url)) continue;
    const out = await inTime(send<{ filled: string[] }>(tabId, f.frameId, { t: "doFill", values: { otp: found.code }, origin: report.origin }, f.documentId), 5000);
    return { ok: !!out?.filled.length };
  }
  return { ok: false, reason: "no-box" };
}

/** A link goes somewhere at once, so it needs the person's yes and a sender that fits the top page. */
async function mailLinkFromPopup(tabId: number, id: string, confirmed: boolean): Promise<{ ok: boolean; reason?: string }> {
  if (!confirmed || !(await extSettings()).mailCodes) return { ok: false, reason: "not-confirmed" };
  const found = (await fetchMailCodes()).find((x) => x.id === id);
  if (!found) return { ok: false, reason: "gone" };
  const tab = await ext.tabs.get(tabId);
  if (!mailBelongsHere(found, tab.url ?? "") || !linkIsSafe(found)) return { ok: false, reason: "other-sender" };
  await ext.tabs.update(tabId, { url: found.link! });
  return { ok: true };
}

/** Opt-in. The server's told nothing about this page: the matching happens here. Only the
 *  domain is shown, because the sender's name is whatever the email says. The domain is
 *  only what the From line says as well, with no DKIM or SPF behind it (SECURITY). */
async function mailRows(kinds: string[], url: string | undefined): Promise<{ mail: unknown[]; otherMail: string[] }> {
  if (!client?.unlocked || !url || !(await extSettings()).mailCodes) return { mail: [], otherMail: [] };
  if (!kinds.some((k) => k === "otp" || k === "email-first" || k === "signin")) return { mail: [], otherMail: [] };
  const ranked = rankMailCodes(await fetchMailCodes(), url, savedDomainsOf(client.allItems()));
  const here = ranked.filter((r) => r.matches);
  const otherMail = kinds.includes("otp") ? [...new Set(ranked.filter((r) => !r.matches && r.code).map((r) => r.from_domain))] : [];
  return {
    otherMail,
    mail: here.map((r) => ({
      id: r.id,
      domain: r.from_domain,
      ago: agoText(r.agoSeconds),
      code: kinds.includes("otp") ? r.code : null,
      linkHost: linkIsSafe(r) ? linkHostOf(r.link) : null,
    })),
  };
}

// ---- Filling as a page opens (plan 6.6, D153 and D154) --------------------------------------

/** After this many tries that put nothing in, a page has had its chance. */
const OPEN_TRIES = 6;
/** Addresses remembered per tab. More than a sign-in ever takes. */
const OPEN_DONE = 40;
/** Tabs being filled right now, and the report that came in meanwhile. */
const opening = new Map<number, (() => Promise<void>) | null>();
const openTries = new Map<string, number>();

const localTest = (u: URL) => __TEST_BUILD__ && !testFlags.noLocalHttp && (u.hostname === "localhost" || u.hostname.endsWith(".localhost"));

/** The login to put in as this page opens, if any. The settings and the vault decide; whether the
 *  page really is a way in, and shows its boxes, is for the page's side (content.ts). */
async function openChoice(tabId: number, url: string, kind: string | undefined) {
  const matches = matchesHere(url);
  if (!matches.length || isOwnVaultPage(url)) return null;
  const s = await extSettings();
  if (!s.fillOnOpen && !matches.some((m) => m.item.body.autofillOnLoad)) return null;
  const flow = flowFor((await getFlows())[String(tabId)], hostOf(url) ?? "", sameSite);
  const rules: OpenRules = {
    everyLogin: s.fillOnOpen,
    allowPlainHttp: (u) => (s.fillOnOpen && s.fillOnOpenHome && isPrivateHost(u.hostname)) || localTest(u),
    typedUser: (await typedBefore(tabId, url))?.username,
    flowItem: flow?.itemId,
  };
  const choice = loginToFillOnOpen(
    { url, frameId: 0, kind },
    matches.map((m) => ({ id: m.item.id, kind: m.kind, optedIn: !!m.item.body.autofillOnLoad, reprompt: !!m.item.body.reprompt, downgrade: m.downgrade, username: m.item.body.username, usedAt: recents[m.item.id], addresses: m.item.body.urls?.length })),
    rules,
  );
  // "On click" means nothing goes in without one.
  return choice && !(await fillsOnClickOnly()) ? choice : null;
}

/** A step that was filled: where, in which document, and when. */
type Opened = { step: string; doc?: string; at: number };
const openDone = async (): Promise<Record<string, Opened[]>> => ((await session.get("onLoadDone")).onLoadDone as Record<string, Opened[]>) ?? {};
/** A page that comes back this soon was most likely turned down: what was in it was wrong, so it
 *  isn't put in again. Later it's another visit, and is filled like the first. */
const OPEN_AGAIN_MS = 30_000;
const thisVisit = (d: Opened, doc: string | undefined) => !doc || d.doc === doc || Date.now() - d.at < ((__TEST_BUILD__ && testFlags.openAgainMs) || OPEN_AGAIN_MS);

/** For a page saying hello: is a fill about to come? */
async function fillsHere(tabId: number, url: string, doc: string | undefined): Promise<boolean> {
  return !((await openDone())[String(tabId)] ?? []).some((d) => d.step.endsWith(` ${url}`) && thisVisit(d, doc)) && !!(await openChoice(tabId, url, "signin"));
}

async function maybeFillOnOpen(tabId: number, sender: chrome.runtime.MessageSender, report: PageReport) {
  const url = sender.url;
  // Every page reports, and nearly all of them stop on this line.
  if (!url || sender.frameId !== 0 || !openSteps(report.best).length || !savedHere(url)) return;
  const job = () => fillOnOpen(tabId, url, senderOrigin(sender), (sender as { documentId?: string }).documentId, report.best!);
  if (opening.has(tabId)) return void opening.set(tabId, job);
  let next: (() => Promise<void>) | null = job;
  try {
    while (next) {
      opening.set(tabId, null);
      await next();
      next = opening.get(tabId) ?? null;
    }
  } finally {
    opening.delete(tabId);
  }
}

async function fillOnOpen(tabId: number, url: string, origin: string, documentId: string | undefined, kind: string) {
  const choice = await openChoice(tabId, url, kind);
  if (!choice) return;
  // Once per step and visit, across worker restarts: a page that blanks itself or keeps drawing
  // itself again doesn't get filled over and over.
  const step = `${kind} ${url}`;
  const mine = (await openDone())[String(tabId)] ?? [];
  const tried = `${tabId} ${documentId ?? ""} ${step}`;
  if (mine.some((d) => d.step === step && thisVisit(d, documentId)) || mine.filter((d) => d.doc === documentId).length >= OPEN_DONE || (openTries.get(tried) ?? 0) >= OPEN_TRIES) return;
  // Not until someone's looking. The page reports again when they are.
  if (!(await send<boolean>(tabId, 0, { t: "whenSeen" }, documentId))) return;
  const body = client?.unlocked ? client.get(choice.id)?.body : undefined;
  if (!body) return;
  if (openTries.size > 500) openTries.clear();
  openTries.set(tried, (openTries.get(tried) ?? 0) + 1);
  const all: Record<string, string | undefined> = { username: body.username, password: body.password };
  const values = Object.fromEntries(openSteps(kind).flatMap((r) => (all[r] ? [[r, all[r]!]] : [])));
  if (__TEST_BUILD__ && testFlags.fillDelayMs) await new Promise((r) => setTimeout(r, testFlags.fillDelayMs));
  const out = await inTime(send<{ filled: string[]; done: boolean }>(tabId, 0, { t: "doFill", values, origin, unasked: choice.care }, documentId), 5000);
  if (__TEST_BUILD__) testLog.doFills.push({ tabId, url, keys: Object.keys(values), filled: out?.filled });
  if (!out) return;
  if (out.done) {
    const done = await openDone();
    done[String(tabId)] = [...(done[String(tabId)] ?? []), { step, doc: documentId, at: Date.now() }].slice(-2 * OPEN_DONE);
    await session.set({ onLoadDone: done });
  }
  if (!out.filled.length) return;
  // The next step carries on with the same login. Nobody asked for this, so it doesn't put the
  // lock off, and it isn't a use of the login until it's sent (noteSignIn).
  const flows = await getFlows();
  flows[String(tabId)] = { ...afterFill(flows[String(tabId)], choice.id, hostOf(url) ?? "", out.filled, sameSite), unsent: true };
  await session.set({ flows });
}

/** The frame holding this token, and only that one: a page can open a second menu of its
 *  own in another frame, and "the first frame with a menu" would be the wrong one. */
async function tokenOwner(tabId: number, kind: "ownsMenu" | "ownsSave", token: unknown): Promise<(FrameRow & { origin: string; relayed?: FrameRefLike }) | null> {
  if (typeof token !== "string" || !/^[0-9a-f]{32}$/.test(token)) return null;
  const list = await frames(tabId);
  const answers = await Promise.all(list.map((f) => inTime(send<{ origin: string; url: string; relayed?: FrameRefLike } | false>(tabId, f.frameId, { t: kind, token }, f.documentId), REPORT_MS)));
  const owners = list.flatMap((f, i) => {
    const a = answers[i];
    // `relayed`: this frame drew the menu for a box in a smaller frame inside it (D137).
    // Only for a frame that is really inside the one that drew it.
    const relayed = a && a.relayed && Number.isInteger(a.relayed.frameId) && isInside(list, a.relayed.frameId, f.frameId) ? { frameId: a.relayed.frameId, documentId: a.relayed.documentId } : undefined;
    return a ? [{ ...f, url: a.url, origin: a.origin, ...(relayed ? { relayed } : {}) }] : [];
  });
  return owners.length === 1 && owners[0].origin !== "null" ? owners[0] : null;
}

// ---- Firefox: the on-page menu hands off to the toolbar panel (D78) -------------
// Firefox has no reading that tells us the menu is really showing (press.ts), so a click
// there never fills. It opens the toolbar panel with the login it named at the top, and
// the fill is one more click there, where a page can't cover anything. What the menu
// says is only a suggestion to the panel: the fill goes through the panel's own checks.

/** How long a pick waits for the panel. */
const HANDOFF_MS = 60_000;
/** How long after a page's menu or save bar opened the panel that the panel asks for a
 *  deliberate press (D79). Generous: a person takes a second or two at most. */
const PAGE_OPENED_MS = 10_000;

type Handoff = { itemId: string | null; host: string; at: number; siteless?: boolean };
type FrameRefLike = { frameId: number; documentId?: string };

/** Whether frame `inner` is somewhere inside frame `outer` in this tab. */
function isInside(list: FrameRow[], inner: number, outer: number): boolean {
  let up = list.find((x) => x.frameId === inner);
  for (let i = 0; i < 12 && up && up.parentFrameId >= 0; i++) {
    if (up.parentFrameId === outer) return true;
    up = list.find((x) => x.frameId === up!.parentFrameId);
  }
  return false;
}

/** A card or an address isn't tied to a site: a row for the menu and the panel. A card
 *  shows its brand and last four digits, never more. */
function sitelessRow(item: Item): Candidate {
  const b = item.body;
  const digits = (b.cardNumber ?? "").replace(/\D/g, "");
  const hint = b.kind === "card" ? [b.cardBrand ?? "", digits.length >= 8 ? `ending ${digits.slice(-4)}` : ""].filter(Boolean).join(" ") : [b.firstName ?? "", b.lastName ?? ""].filter(Boolean).join(" ");
  return { id: item.id, title: b.title, username: hint, hasTotp: false, kind: b.kind, downgrade: false, reprompt: !!b.reprompt };
}

/** Cards for a frame with a card form, addresses for one with an address form. */
function sitelessRows(kinds: string[]): Candidate[] {
  const c = client;
  if (!c?.unlocked) return [];
  const want = new Set<string>(kinds.filter((k) => k === "card" || k === "identity"));
  if (!want.size) return [];
  return offered(c.search(""))
    .filter((i) => want.has(i.body.kind) && !i.body.archived)
    .slice(0, 6)
    .map(sitelessRow);
}
/** Per tab, as a promise, so a panel that opens before the check's done waits for it. */
const handoffs = new Map<number, Promise<Handoff | null>>();
/** When a page last got the panel opened, from any tab. Set before anything's checked, so
 *  a frame a page made up (a wrong token) still makes the panel careful. */
let pageOpenedAt = 0;

function startHandoff(tabId: number, m: { token: string; itemId?: string }): Promise<Handoff | null> {
  pageOpenedAt = Date.now();
  const job = (async (): Promise<Handoff | null> => {
    await boot();
    await reloading;
    if (await fillsOnClickOnly()) return null;
    const owner = await tokenOwner(tabId, "ownsMenu", m.token);
    if (!owner) return null;
    // A card or an address (D137): only one the menu could have shown, which is one whose
    // kind of form is in the frame the box is in. It isn't tied to a site, so what's
    // remembered is the page the tab is on.
    const item = typeof m.itemId === "string" && client?.unlocked ? client.get(m.itemId) : undefined;
    if (item && (item.body.kind === "card" || item.body.kind === "identity")) {
      const at = owner.relayed ?? owner;
      const report = await inTime(send<PageReport>(tabId, at.frameId, { t: "report" }, at.documentId), REPORT_MS);
      if (!report?.kinds?.includes(item.body.kind)) return null;
      let top = "";
      try {
        top = (await ext.tabs.get(tabId)).url ?? "";
      } catch {
        /* the tab's gone */
      }
      return { itemId: item.id, host: hostOf(top) ?? "", at: Date.now(), siteless: true };
    }
    // A login is handed to the panel on Firefox only (D78); elsewhere the menu fills it.
    if (!HANDS_OFF) return null;
    // Only a login the menu could have shown for that frame.
    const known = typeof m.itemId === "string" && !!client?.unlocked && (await orderedCandidates(tabId, owner.url)).some((c) => c.id === m.itemId);
    return { itemId: known ? m.itemId! : null, host: hostOf(owner.url) ?? "", at: Date.now() };
  })();
  handoffs.set(tabId, job);
  return job;
}

async function openPanelFromPage(): Promise<boolean> {
  pageOpenedAt = Date.now();
  if (APP_BUILD) return toApp({ t: "app:panel", what: "site" }).then(() => true, () => false);
  try {
    // Firefox 149 and later open it with no gesture (bug 1799344). Earlier ones refuse, and
    // the frame says where to click instead. It always opens in the focused window.
    await (ext.action as unknown as { openPopup?: () => Promise<void> }).openPopup?.();
    return true;
  } catch {
    return false;
  }
}

/** For the panel: the login the page's menu picked, if the tab's still on that site. */
async function handoffFor(tabId: number): Promise<{ item: Candidate | null; pageOpened: boolean }> {
  const pageOpened = Date.now() - pageOpenedAt < PAGE_OPENED_MS;
  const h = await handoffs.get(tabId);
  if (!h?.itemId || Date.now() - h.at > HANDOFF_MS || !client?.unlocked) return { item: null, pageOpened };
  let url = "";
  try {
    url = (await ext.tabs.get(tabId)).url ?? "";
  } catch {
    /* the tab's gone */
  }
  if (hostOf(url) !== h.host) return { item: null, pageOpened };
  if (h.siteless) {
    const it = client.get(h.itemId);
    return { item: it && (it.body.kind === "card" || it.body.kind === "identity") ? sitelessRow(it) : null, pageOpened };
  }
  const item = (await orderedCandidates(tabId, url)).find((c) => c.id === h.itemId) ?? null;
  return { item, pageOpened };
}

async function handleMenu(m: MenuRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  // Before anything that waits, so a panel opening right now finds it.
  // Every browser now: a card or an address is handed to the panel everywhere (D137).
  if (m.t === "menuHandoff" && sender.tab?.id !== undefined) {
    await startHandoff(sender.tab.id, m);
    return { ok: true };
  }
  await boot();
  await reloading;
  const tabId = sender.tab?.id;
  if (tabId === undefined) return null;
  if (m.t === "menuSize") {
    // Only its size, to the frame that opened it, so the box fits what it shows.
    const o = await tokenOwner(tabId, "ownsMenu", m.token);
    if (o && Number.isFinite(m.h)) await send(tabId, o.frameId, { t: "menuResize", h: m.h, token: m.token }, o.documentId);
    return null;
  }
  // Firefox has no way to tell this menu is really showing (press.ts), and "on click" means
  // no inline menu at all. The menu says so, and this holds whatever it says. On Firefox
  // the menu may list logins and open the panel, and nothing else (D78).
  if (await fillsOnClickOnly()) return { ok: false, reason: "popup", locked: false, candidates: [] };
  if (HANDS_OFF && m.t !== "menuList" && m.t !== "menuOpenPopup") return { ok: false, reason: "popup", locked: false, candidates: [] };
  const owner = await tokenOwner(tabId, "ownsMenu", m.token);
  if (!owner) return { ok: false, reason: "popup", locked: false, candidates: [] };
  const hostFrame = owner.frameId;
  const url = owner.url;
  const inFrame = <T>(msg: ToContent) => send<T>(tabId, hostFrame, msg, owner.documentId);
  // A menu a bigger frame drew for a box in a small one (D137) only suggests: it lists the
  // cards and addresses for that box's frame, opens the panel, and does nothing else. No
  // login, passkey, code or new password goes anywhere from it.
  const relayed = owner.relayed;
  // In the app a card it has asked about goes in from it too (D187).
  if (relayed && m.t !== "menuList" && m.t !== "menuOpenPopup" && m.t !== "menuClose" && m.t !== "menuCard") return { ok: false, reason: "popup", locked: false, candidates: [] };
  const kindsOf = async (): Promise<string[]> => {
    const report = relayed ? await inTime(send<PageReport>(tabId, relayed.frameId, { t: "report" }, relayed.documentId), REPORT_MS) : await inFrame<PageReport>({ t: "report" });
    // What fits the box the menu is on, when the page can say; the whole page otherwise.
    return report?.menuKinds ?? report?.kinds ?? [];
  };
  const checked = async (itemId: string) => (await inFrame<{ ok: boolean; reason?: string }>({ t: "menuCheck", itemId, token: m.token })) ?? { ok: false };
  switch (m.t) {
    case "menuList": {
      if (!client?.unlocked) return { locked: true, candidates: [] };
      const kinds = await kindsOf();
      // Cards and addresses for a box of theirs: a title and a card's last four digits, in
      // a frame the page can't read. Picking one opens the panel, which asks (D137).
      const cards = sitelessRows(kinds);
      if (relayed) return { locked: false, candidates: [], kinds, cards, relayed: true, handoff: HANDS_OFF };
      const list = await orderedCandidates(tabId, url);
      // Titles and usernames only, in a frame the page can't read. Picking one opens the panel.
      if (HANDS_OFF) return { locked: false, candidates: list, handoff: true, kinds, cards };
      // Firefox's menu doesn't act on a click, so its passkeys are in the toolbar panel.
      const passkeys = HANDS_OFF ? [] : await offerRows(tabId, client, hostFrame);
      return { locked: false, ...pageRows(list, url), kinds, cards, url, passkeys, ...(await mailRows(kinds, url)) };
    }
    case "menuPick": {
      if (!client?.unlocked) return { ok: false, reason: "locked" };
      // The frame that hosts the menu re-checks that the menu's really visible.
      const check = await checked(m.itemId);
      if (!check?.ok) return { ok: false, reason: "popup", detail: check?.reason };
      const item = client.get(m.itemId);
      if (!item || item.body.kind === "card" || item.body.kind === "identity" || item.body.reprompt) return { ok: false, reason: "popup" };
      const r = await fill(tabId, m.itemId, { onlyFrame: hostFrame });
      return r.ok ? r : { ok: false, reason: "popup", detail: r.reason };
    }
    case "menuCard": {
      if (!APP_BUILD || !client?.unlocked) return { ok: false, reason: "popup" };
      const check = await checked(m.itemId);
      if (!check?.ok) return { ok: false, reason: "popup", detail: check?.reason };
      // Only one the menu could have shown for this box, and never one that asks for the password again.
      if (!sitelessRows(await kindsOf()).some((c) => c.id === m.itemId && !c.reprompt)) return { ok: false, reason: "popup" };
      const asked = await fill(tabId, m.itemId, { underMenu: true });
      if (asked.ok || asked.reason !== "confirm-card") return { ok: false, reason: "popup" };
      const frames = asked.frames ?? [];
      const known = Array.isArray(m.frames) ? m.frames : [];
      const site = originOf((await ext.tabs.get(tabId)).url ?? "");
      if (!site) return { ok: false, reason: "popup" };
      // Also when a frame has come since that wasn't named.
      if (m.sure !== true || frames.some((f) => !known.includes(f))) return { ok: false, ask: { site, frames, fills: asked.fills ?? [] } satisfies CardAsk };
      // The menu may lie over the boxes, also those of other frames, and what's covered isn't filled.
      await inFrame({ t: "menuDone", token: m.token });
      const r = await fill(tabId, m.itemId, { confirmCard: true, confirmFrames: known });
      const said = !r.ok ? "Couldn't fill this page. Try it from the key button." : r.left?.length ? `Filled, but left out ${r.left.join(", ")}: that box can't be seen.` : "";
      if (said) await send(tabId, 0, { t: "notice", text: said });
      return { ok: r.ok };
    }
    case "menuPasskey": {
      if (!client?.unlocked) return { ok: false };
      // The same check as filling a login, and the prompt's window comes after it.
      const check = await checked("passkey");
      if (!check?.ok) return { ok: false, reason: "popup" };
      if (!(await offerRows(tabId, client, hostFrame)).some((o) => o.key === m.key && o.credentialId === m.credentialId)) return { ok: false };
      return useOffer(tabId, m.key, m.credentialId);
    }
    case "menuMailCode":
    case "menuMailLink": {
      if (!client?.unlocked) return { ok: false };
      // The same check as filling a login: the menu has to be really visible.
      const check = await checked("mail");
      if (!check?.ok) return { ok: false, reason: "popup" };
      const found = (await fetchMailCodes()).find((x) => x.id === m.id);
      if (!found) return { ok: false, reason: "gone" };
      // Decided here as well as in the menu.
      if (!mailBelongsHere(found, url)) return { ok: false, reason: "other-sender" };
      if (m.t === "menuMailCode") {
        if (!found.code) return { ok: false };
        const out = await inFrame<{ filled: string[] }>({ t: "doFill", values: { otp: found.code }, origin: owner.origin });
        return { ok: !!out?.filled.length };
      }
      if (!m.confirmed || !linkIsSafe(found)) return { ok: false, reason: "not-confirmed" };
      await ext.tabs.update(tabId, { url: found.link! });
      return { ok: true };
    }
    case "menuGenerate": {
      if (!client?.unlocked) return { ok: false };
      const check = await checked("generate");
      if (!check?.ok) return { ok: false, reason: "popup", detail: check?.reason };
      return { ok: await generateInto(tabId, hostFrame, url, m.itemId) };
    }
    case "menuClose":
      await inFrame({ t: "report" });
      return null;
    case "menuOpenPopup":
      // Needs a user gesture on some versions; the toolbar icon's still there.
      return openPanelFromPage();
  }
}

async function handleSave(m: SaveRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  // Firefox: Save opens the toolbar panel, which asks the same question (D78). The
  // panel's marked careful before anything waits or the token's checked, like the menu's,
  // so it's careful whoever asked.
  if (m.t === "saveOpenPopup") return HANDS_OFF && sender.tab?.id !== undefined ? openPanelFromPage() : null;
  await boot();
  const tabId = sender.tab?.id;
  if (tabId === undefined) return null;
  // Only the bar the top page opened, which holds this token. A page that frames our page
  // itself, having learned its address, doesn't have one.
  const owner = await tokenOwner(tabId, "ownsSave", m.token);
  if (!owner || owner.frameId !== 0) return null;
  if (m.t === "saveOffer") {
    const p = await pendingSave(tabId);
    // Nothing to ask about (it failed, was answered, ran out): the bar has no reason to be there.
    if (!p) {
      await send(tabId, 0, { t: "hideSave" });
      return { none: true };
    }
    await send(tabId, 0, { t: "saveDrawn", token: m.token });
    // Only what's needed to ask: never the password back.
    return { kind: p.offer.kind, username: p.offer.username ?? "", host: p.offer.host };
  }
  // Firefox can't judge a press on the bar (press.ts): saving goes through the popup there.
  if (HANDS_OFF && m.answer !== "dismiss") return null;
  await answerSave(tabId, m.answer);
  return null;
}

// ---- Test builds only: esbuild drops all of this from a release ------------------------------

const testFlags = { noDocumentId: false, fillDelayMs: 0, noLocalHttp: false, openAgainMs: 0 };

const testLog = {
  doFills: [] as { tabId: number; url: string; keys: string[]; filled?: string[] }[],
  notices: [] as string[],
  reportCount: {} as Record<number, number>,
  /** Every message to and from a page, by tab and kind, to see what a page costs. */
  messages: {} as Record<number, Record<string, number>>,
};

function countMessage(tabId: number | undefined, t: string) {
  if (tabId === undefined) return;
  const mine = (testLog.messages[tabId] ??= {});
  mine[t] = (mine[t] ?? 0) + 1;
}

async function handleTest(m: { op: string; [k: string]: unknown }): Promise<unknown> {
  await boot();
  switch (m.op) {
    case "bookmarkRun": {
      // Everything on a test machine shares one address, so nginx's limit can get in the way.
      const sync = async () => {
        for (let i = 0; i < 20; i++) {
          try {
            return await client!.sync();
          } catch (e) {
            if (!/too many/i.test(String(e))) throw e;
            await new Promise((r) => setTimeout(r, 2000));
          }
        }
        throw new Error("Rate limited for too long");
      };
      await sync();
      await runBookmarks();
      await sync();
      return bookmarkState();
    }
    case "bookmarkBreak":
      // So a test can see what a failed sync looks like on screen.
      bookmarkFailure = (m.error as string) ?? null;
      return { ok: true };
    case "seedBody": {
      const it = await client!.saveNew(await client!.personalVaultId(), m.body as ItemBody);
      await client!.sync();
      return { id: it.id };
    }
    case "bookmarkPlant": {
      const vaultId = await client!.createSharedVault(`Planted ${Date.now()}`);
      await client!.saveNew(vaultId, newBody("bookmark", m.title as string, { bookmark: { parent: "root:bar", pos: 1, url: m.url as string } }));
      return { vaultId };
    }
    case "bookmarkItems":
      return client!.allItems({ includeSystem: true }).filter((i) => i.body.kind === "bookmark").map((i) => ({ id: i.id, vaultId: i.vaultId, title: i.body.title, ...i.body.bookmark }));
    case "idle":
      await onIdleState(m.state as string);
      return { unlocked: !!client?.unlocked };
    case "restartLike":
      // What a browser restart does here, for an engine where a test can't restart it.
      await session.remove(["unlock", "vaultSession"]);
      client = null;
      booted = null;
      await boot();
      return { unlocked: !!(client as VaultClient | null)?.unlocked };
    case "staleSecret":
      // What a password changed in a page that didn't say so would leave behind.
      await session.set({ unlock: b64u(crypto.getRandomValues(new Uint8Array(64))) });
      client = null;
      booted = null;
      await boot();
      return { unlocked: !!(client as VaultClient | null)?.unlocked };
    case "kept": {
      const kept = await store.getMeta<{ ct?: string; unlock?: string }>(KEPT_UNLOCK);
      return { kept: !!kept, sealed: !!kept?.ct && !kept.unlock };
    }
    case "sleepGap":
      await session.set({ beat: Date.now() - (m.ms as number) });
      await noticeSleep();
      return { unlocked: !!client?.unlocked };
    case "reports":
      return { report: frameReports.get(`${m.tabId}:${(m.frameId as number) ?? 0}`) ?? null, count: testLog.reportCount[m.tabId as number] ?? 0 };
    case "log":
      return testLog;
    case "noClipRead":
      clipboardTest.pretendNoRead(!!m.on);
      return { ok: true };
    case "clipDue":
      await clearClipboardIfOurs();
      return { ok: true };
    case "clipWrite":
      return { ok: await writeClipboard(m.text as string) };
    case "loadPack":
      packRules = await loadPack(fromB64u(m.pack as string), m.signature as string);
      return { rules: packRules.length };
    case "resetPack":
      await store.setMeta("rules_pack_version", 0);
      packRules = null;
      return { rules: (await shippedPack()).length };
    case "items":
      return client!.allItems().map((i) => ({ id: i.id, title: i.body.title, username: i.body.username, password: i.body.password, pendingPassword: i.body.pendingPassword, tags: i.body.tags ?? [], urls: i.body.urls ?? [], match: i.body.match, history: i.body.passwordHistory?.length ?? 0 }));
    case "patchItem": {
      const it = client!.get(m.id as string);
      if (!it) throw new Error("No such item");
      await client!.update(it.id, { ...it.body, ...(m.patch as Partial<ItemBody>) });
      return { ok: true };
    }
    case "settings":
      return vaultSettings();
    case "flags":
      Object.assign(testFlags, m.flags);
      return testFlags;
    case "pending":
      return ((await session.get("pendingSave")).pendingSave as PendingSave[]) ?? [];
    case "handoff":
      return { ...(await handoffFor(m.tabId as number)), pageOpenedAt };
    case "pageOpened":
      // Start or end the panel's careful time, so tests don't hang on the clock.
      pageOpenedAt = m.on ? Date.now() : 0;
      return { ok: true };
    case "addCard":
      await client!.saveNew(await client!.personalVaultId(), newBody("card", m.title as string, { cardNumber: m.cardNumber as string, cardCvv: m.cardCvv as string }));
      return { ok: true };
    case "rules":
      return client!.allItems({ includeSystem: true }).filter((i) => i.body.kind === "site_rule").map((i) => i.body.rule);
    // The desktop app's profiles, which no plain browser has.
    case "scope":
      await setScope(store, m.scope);
      return scoped();
    case "hear":
      await hearKin(2, m.news as News);
      return fillChoice();
    case "misses":
      return { list: await misses(), stored: JSON.stringify((await store.getMeta(FILL_MISSES)) ?? null) };
    case "saveRule":
      await client!.saveNew(await client!.personalVaultId(), newBody("site_rule", "Taught", { rule: m.rule as SiteRule }));
      return { ok: true };
    case "seedItems": {
      const c = client!;
      const vault = await c.personalVaultId();
      for (let i = 0; i < (m.count as number); i++) {
        await c.saveNew(vault, newBody("login", `Seed ${i}`, { username: `seed${i}@example.com`, password: `Seed-Pass-${i}`, urls: [{ url: `https://seed${i}.example.com` }] }));
      }
      return { ok: true, total: c.allItems().length };
    }
    default:
      throw new Error(`No test op ${m.op}`);
  }
}

ext.runtime.onMessage.addListener((msg: { t: string }, sender, reply) => {
  if (sender.id !== ext.runtime.id) return false;
  const t = msg?.t ?? "";
  // Ours to send, not to answer: for extension pages and the offscreen page.
  if (t === "vaultChanged" || t === "locked" || t === "offscreenClip" || t.startsWith("app:")) return false;
  let p: Promise<unknown>;
  if (APP_BUILD && FROM_APP.includes(t) && t !== "pkClosed") {
    if (!isOurPage(sender, "/bridge.html")) return false;
    p = handleApp(msg as FromApp);
  } else if (t === "appLogins" || t === "appLogin") {
    // Only the app itself, through the page that is there for it: not one of our other pages.
    if (!APP_BUILD || !isOurPage(sender, "/bridge.html")) return false;
    p = handleAppLogin(msg as AppLoginRequest);
  } else if (t.startsWith("pk")) {
    p = boot().then(() => handlePasskey(msg as never, sender, () => client, isThePerson, (tabId, url) => void updateBadge(tabId, url), { store, lockOut: lock, unlock: (password) => unlockWithPassword(client!, password), ...(APP_BUILD ? { hello: helloGuard } : {}) }));
  } else if (t === "menuList" || t === "menuPick" || t === "menuCard" || t === "menuPasskey" || t === "menuMailCode" || t === "menuMailLink" || t === "menuGenerate" || t === "menuClose" || t === "menuOpenPopup" || t === "menuHandoff" || t === "menuSize") {
    if (!isOurPage(sender, "/menu.html")) return false;
    p = handleMenu(msg as MenuRequest, sender);
  } else if (t === "saveOffer" || t === "saveAnswer" || t === "saveOpenPopup") {
    if (!isOurPage(sender, "/save.html")) return false;
    p = handleSave(msg as SaveRequest, sender);
  } else if (t === "pageReport" || t === "hello" || t === "captured" || t === "capturedUser" || t === "submitFailed" || t === "teachResult" || t === "menuUp" || t === "menuUpClose") {
    if (__TEST_BUILD__) countMessage(sender.tab?.id, t);
    p = handleContent(msg as ContentRequest, sender);
  } else if (__TEST_BUILD__ && t === "test") {
    if (!isTrustedPage(sender)) return false;
    p = handleTest(msg as unknown as { op: string });
  } else if (t.startsWith("bs:")) {
    if (!isTrustedPage(sender)) return false;
    p = handleBrowserSync(msg as SyncRequest);
  } else {
    if (!isTrustedPage(sender)) return false; // A content script can't ask for any of this.
    p = handlePage(msg as PageRequest);
  }
  p.then(
    (r) => reply({ ok: true, r }),
    (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e), status: e instanceof ApiError ? e.status : undefined, offline: e instanceof OfflineError }),
  );
  return true;
});

ext.commands.onCommand.addListener((command, tab) => void runCommand(command, tab));

async function runCommand(command: string, tab?: chrome.tabs.Tab) {
  await boot();
  const tabId = tab?.id ?? (await ext.tabs.query({ active: true, currentWindow: true }))[0]?.id;
  if (tabId === undefined) return;
  if (command === "open-menu") await send(tabId, 0, { t: "openMenu" });
  if (command === "fill-last") {
    const t = await ext.tabs.get(tabId);
    const best = (await orderedCandidates(tabId, t.url ?? ""))[0];
    if (best) await fill(tabId, best.id, {});
  }
  if (command === "generate" && client?.unlocked) {
    const t = await ext.tabs.get(tabId);
    await generateInto(tabId, 0, t.url ?? "");
  }
}

ext.contextMenus.onClicked.addListener(async (info, tab) => {
  await boot();
  if (!tab?.id) return;
  if (info.menuItemId === "fill") {
    const best = (await orderedCandidates(tab.id, tab.url ?? ""))[0];
    if (best) await fill(tab.id, best.id, {});
    else await send(tab.id, info.frameId ?? 0, { t: "openMenu" });
  }
  if (info.menuItemId === "generate" && client?.unlocked) {
    await generateInto(tab.id, info.frameId ?? 0, info.frameUrl ?? tab.url ?? "");
  }
});

export const _types = { userId } as const;
