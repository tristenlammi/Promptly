// Messages between the extension's parts. Secrets only ever travel from the background
// to a content script at fill time, and to trusted extension pages when asked.
import { withMac } from "./mac";
import type { OpenCare } from "../../../frontend/src/passwords/core/autofill/flow";

declare global {
  const __APP_BUILD__: boolean;
}

declare const __ENGINE__: string;

const ENGINE = typeof __ENGINE__ === "undefined" ? "chrome" : __ENGINE__;
/** Only Chromium can tell that a menu in a page is really showing (press.ts). Elsewhere what is
 *  picked there is finished in the panel, which no page can cover. */
export const HANDS_OFF = ENGINE !== "chrome";
/** What the computer itself asks with that it's you. */
export const HELLO = ENGINE === "safari" ? "Touch ID" : "Windows Hello";
export const COMPUTER = ENGINE === "safari" ? "Your Mac" : "Windows";

/** A page of ours or the background, and not a page of a site. */
const OURS = typeof location !== "undefined" && /^(chrome|webkit)-extension:$/.test(location.protocol);

const given: typeof chrome = (globalThis as unknown as { browser?: typeof chrome }).browser ?? chrome;
/** A content script has only what it needs to speak with the background, and that is the same everywhere. */
export const ext: typeof chrome = ENGINE === "safari" && OURS ? withMac(given) : given;

/** The build inside the desktop app's browser. Tests run the source without a build. */
export const APP_BUILD: boolean = typeof __APP_BUILD__ !== "undefined" && __APP_BUILD__;

// In the desktop app a tab the extension opens itself would be a bare window. Asked of the app
// (toapp.ts), it's one of the app's tabs, or the vault's screen where the app shows the vault.
if (APP_BUILD && OURS) {
  ext.tabs.create = (async (p: chrome.tabs.CreateProperties) => void (await ext.runtime.sendMessage({ t: "app:open", url: p.url }))) as unknown as typeof ext.tabs.create;
  // The panel is hidden, not ended: closed for real, its web view would be gone. The app sees the title.
  if (["/popup.html", "/passkey.html"].includes(location.pathname)) window.close = () => void (document.title = "promptly:close");
}

/** `menuKinds`: the kind of the form the open menu's box is in, so the menu offers what fits that box and not everything on the page. */
/** `best`: the kind of the form a fill would go in. `passwordShown`: asked for a fill and there's no box for it, yet the page shows a password box. */
/** `analyses`: test builds only, how often this frame has been read. */
export type PageReport = { analyses?: number; url: string; origin: string; kinds: string[]; best?: string; passwordShown?: boolean; menuKinds?: string[]; roles: string[]; fieldCount: number; covered?: boolean; top: boolean };

/** `other`: a login for another service on the same domain, listed apart (match.ts, Auto). */
export type Candidate = { id: string; title: string; username: string; hasTotp: boolean; kind: string; downgrade: boolean; reprompt: boolean; other?: boolean };

export type StateOut = { connected: boolean; serverUrl: string | null; hasKit: boolean; unlocked: boolean; preview: boolean; onClickOnly: boolean; deviceRequests: number };

/** A page's host, without the Public Suffix List: the popup stays light. */
export function pageHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** What a trusted extension page may ask. */
/** Minutes idle, when the browser closes, or never. */
export type LockWhen = number | "browser" | "never";
export type LockChoice = { when: LockWhen; onSleep: boolean };

export type PageRequest =
  | { t: "state" }
  | { t: "unlock"; password: string }
  | { t: "lock" }
  | { t: "forget" }
  /** The desktop app: the vaults in here by name, to choose which of them a profile offers. */
  | { t: "vaultNames" }
  | { t: "session" }
  | { t: "list"; query?: string; kind?: string; favorite?: boolean; totp?: boolean }
  | { t: "counts" }
  | { t: "secretField"; id: string; field: "username" | "password"; reprompted?: boolean }
  | { t: "bookmarkTree" }
  | { t: "openBookmark"; id: string }
  | { t: "matches"; tabId: number; url?: string }
  /** The desktop app: the tab on this address that is in front. Several can be on the same one. */
  | { t: "frontTab"; url: string }
  | { t: "item"; id: string }
  | { t: "totp"; id: string; reprompted?: boolean }
  | { t: "fill"; tabId: number; itemId: string; confirmOrigin?: string; confirmDowngrade?: boolean; confirmLookalike?: boolean; confirmCard?: boolean; confirmFrames?: string[]; reprompted?: boolean }
  | { t: "addLogin"; tabId?: number; title: string; url: string; username: string; password: string }
  | { t: "check"; password: string }
  | { t: "sync" }
  | { t: "setAccess"; onClickOnly: boolean }
  /** Fill sign-in pages as they open, and also over plain http on the home network. */
  | { t: "setFillOnOpen"; on: boolean; home: boolean }
  | { t: "extSettings" }
  | { t: "appDetails"; url: string; itemId?: string | null }
  | { t: "lockChoice" }
  | { t: "setLockChoice"; when: LockWhen; onSleep: boolean }
  | { t: "unlockWithSecret"; secret: string }
  | { t: "setMailCodes"; on: boolean }
  | { t: "setPin"; pin: string | null }
  /** The desktop app: opening the vault with Windows Hello. `offer`: worth asking about, now that it's open. */
  | { t: "helloState" }
  | { t: "helloSet"; on: boolean }
  | { t: "helloLater" }
  | { t: "helloUnlock" }
  | { t: "pinUnlock"; pin: string }
  | { t: "scanTabQr"; windowId?: number }
  | { t: "addTotp"; itemId: string | null; uri: string; title: string; url: string; replace?: boolean }
  | { t: "saveOfferFor"; tabId: number }
  | { t: "saveAnswerFor"; tabId: number; answer: "save" | "update" | "never" | "dismiss" }
  | { t: "teach"; tabId: number }
  | { t: "reportForm"; tabId: number }
  /** Boxes learnt from someone signing in on this page's site. */
  | { t: "learntHere"; tabId: number }
  | { t: "forgetLearnt"; tabId: number }
  | { t: "connected"; serverUrl: string; token: string; deviceId: string; userId: string }
  | { t: "activity" }
  | { t: "generate"; host?: string | null; mode?: "password" | "passphrase" | "pin" | "username" }
  | { t: "mailForTab"; tabId: number }
  | { t: "mailCodeFill"; tabId: number; id: string }
  | { t: "mailLinkOpen"; tabId: number; id: string; confirmed?: boolean }
  | { t: "bookmarkState" }
  | { t: "bookmarkSyncNow" }
  | { t: "setBookmarks"; on: boolean }
  | { t: "bookmarkAnswer"; go: boolean }
  | { t: "bookmarkExport" }
  | { t: "plusBase" }
  | { t: "plusAddress"; email: string; host?: string | null }
  | { t: "aliasDomains" }
  | { t: "aliasNew"; tabId: number; domainId?: string; custom?: string }
  | { t: "clipWatch"; text: string }
  | { t: "clipClear" }
  /** What the on-page menu picked for the toolbar panel (a login on Firefox, D78; a card or
   *  address anywhere, D137), and whether a page opened this panel. */
  | { t: "handoffFor"; tabId: number };

export type FillOutcome =
  | { ok: true; filled: string[]; left?: string[] }
  | { ok: false; reason: "locked" | "no-fields" | "covered" | "no-frame" | "no-answer" | "reprompt" }
  | { ok: false; reason: "confirm-origin"; origin: string; fills?: string[] }
  | { ok: false; reason: "confirm-downgrade"; origin: string; fills?: string[] }
  | { ok: false; reason: "confirm-lookalike"; origin: string; lookalike: string; fills?: string[] }
  | { ok: false; reason: "confirm-card"; frames: string[]; fills?: string[] };

/** Selectors for the boxes someone just typed that capture in, on a page we couldn't fill. It's
 *  compared with what's saved and nothing else: no offer to save comes of it (learn.ts). */
export type Lesson = { boxes: { username?: string; password?: string }; guess: boolean };

/** What a content script may ask. Never a secret back, only titles for its own tab. */
export type ContentRequest =
  | { t: "pageReport"; report: PageReport }
  | { t: "hello"; url: string }
  | { t: "captured"; capture: { kind: string; username?: string; password?: string; newPassword?: string; host: string; url: string; at: number }; lesson?: Lesson }
  | { t: "capturedUser"; username: string; box?: string }
  | { t: "submitFailed" }
  | { t: "teachResult"; rule: { host: string; username?: string; password?: string; submit?: string; otp?: string } }
  /** This frame is too small to show its own menu (a hosted card box): the frame around it
   *  draws one, at this box's place. `source` is the frame the box is in, carried along
   *  when a frame in between passes it further up (D137). */
  | { t: "menuUp"; rect: FrameRect; source?: FrameRef }
  | { t: "menuUpClose" };

/** A box's place in its own frame's viewport. */
export type FrameRect = { left: number; top: number; right: number; bottom: number };
/** One document in a tab. */
export type FrameRef = { frameId: number; documentId?: string };

/** What the menu has to ask before a card or an address goes in. */
export type CardAsk = { site: string; frames: string[]; fills: string[] };

/** What the inline menu frame may ask. */
export type MenuRequest = { token: string } & (
  | { t: "menuList" }
  | { t: "menuPick"; itemId: string }
  /** The app's browser: a card or an address, filled from the menu itself (D187). First without
   *  `sure`, which only says what would go where; then with it, and the frames that were named. */
  | { t: "menuCard"; itemId: string; sure?: boolean; frames?: string[] }
  | { t: "menuMailCode"; id: string }
  | { t: "menuPasskey"; key: string; credentialId: string }
  | { t: "menuMailLink"; id: string; confirmed?: boolean }
  | { t: "menuGenerate"; itemId?: string }
  | { t: "menuClose" }
  | { t: "menuOpenPopup" }
  /** Firefox: a row was clicked, so the toolbar panel opens with it at the top. */
  | { t: "menuHandoff"; itemId?: string }
  | { t: "menuSize"; h: number }
);

export type SaveRequest = { token: string } & ({ t: "saveAnswer"; answer: "save" | "update" | "never" | "dismiss" } | { t: "saveOffer" } | { t: "saveOpenPopup" });

/** From the background to a frame's content script. */
export type ToContent =
  | { t: "report"; fresh?: boolean; details?: boolean }
  /** `unasked`: as the page opens, with nobody asking, and how sure the page has to make us (flow.ts). */
  | { t: "doFill"; values: Record<string, string>; origin: string; details?: boolean; unasked?: OpenCare }
  /** Is this page on screen? If not, it reports again once it is. */
  | { t: "whenSeen" }
  /** The vault opened, or a learnt rule changed: ask again what's known about this page. */
  | { t: "again" }
  | { t: "pkOfferResult"; id: number; document: string; origin: string; result: Record<string, unknown> }
  | { t: "menuCheck"; itemId: string; token: string }
  | { t: "menuResize"; h: number; token: string }
  /** The menu has done its work and goes, before anything it covers is filled. */
  | { t: "menuDone"; token: string }
  | { t: "ownsMenu"; token: string }
  | { t: "ownsSave"; token: string }
  | { t: "showSave"; kind: string }
  | { t: "hideSave" }
  /** The bar holding this token has its question: it stays. */
  | { t: "saveDrawn"; token: string }
  | { t: "checkFailed" }
  | { t: "openMenu" }
  /** Draw the menu for a box in the frame `child` (one of this document's own iframes), at
   *  `rect` inside it. The box itself is in `source`. Such a menu only suggests (D137). */
  | { t: "openMenuFor"; child: number; rect: FrameRect; source: FrameRef }
  /** The box in frame `from` lost focus: a menu drawn for that frame goes. */
  | { t: "closeMenuFor"; from: number }
  | { t: "fillGenerated"; password: string; origin: string }
  | { t: "teachStart" }
  | { t: "inFront" }
  | { t: "describeForm" }
  | { t: "routeChanged" }
  | { t: "notice"; text: string };
