/**
 * Notifications inside Promptly for desktop.
 *
 * The server decides what to notify exactly as it does for a phone or a
 * browser (categories, quiet hours, the daily summary, blocks, and this
 * device's own switch in Settings, Notifications). The desktop app is one
 * more row in that device list; it just has no push service, so this page
 * collects what was sent to it (`POST /api/notifications/desktop/next`, which
 * waits until there is something) and shows each one as a toast through the
 * app. Nothing here runs in a browser.
 */
import { notificationsApi } from "@/api/notifications";

import { badgesStale } from "@/hooks/useNavBadges";

import { desktopDeviceId, desktopInfo, desktopNotify } from "./desktop";

/** What the server sends: the same JSON a web push carries, plus `at`. */
export interface DesktopItem {
  title?: unknown;
  body?: unknown;
  url?: unknown;
  category?: unknown;
  /** "Without sound" in Settings, Notifications. */
  silent?: unknown;
  /** Unix seconds when it was sent. */
  at?: unknown;
  /** A "this was read elsewhere" note for phones: nothing to show. */
  clear?: unknown;
}

export interface Looking {
  /** Unix seconds now. */
  now: number;
  /** The page's own path. */
  path: string;
  /** The window is on screen and has the keyboard. */
  focused: boolean;
}

/** Older than this it isn't news (the app was closed, or asleep). */
export const STALE_SECONDS = 120;

/** The toast for one item, or null when there's nothing to show. Pure. */
export function toastFor(item: DesktopItem, looking: Looking): { title: string; body: string; url: string | null; silent?: boolean } | null {
  if (!item || typeof item !== "object" || item.clear) return null;
  const title = typeof item.title === "string" ? item.title.trim() : "";
  if (!title) return null;
  const at = typeof item.at === "number" ? item.at : NaN;
  if (!Number.isFinite(at) || looking.now - at > STALE_SECONDS) return null;
  const url = typeof item.url === "string" && item.url ? item.url : null;
  // The conversation is open and in front of you: same rule as the service worker's.
  if (item.category === "room_message" && url && looking.focused) {
    try {
      if (new URL(url, "http://x").pathname === looking.path) return null;
    } catch {
      /* can't tell: show it */
    }
  }
  return { title, body: typeof item.body === "string" ? item.body : "", url, ...(item.silent === true ? { silent: true } : {}) };
}

let run: AbortController | null = null;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });

function looking(): Looking {
  return {
    now: Date.now() / 1000,
    path: window.location.pathname,
    focused: document.visibilityState === "visible" && document.hasFocus(),
  };
}

/** How far this install has read, kept across page loads so a reload neither
 *  repeats a toast nor misses one. */
const CURSOR_KEY = "promptly.desktop.cursor";
const CURSOR = /^\d{1,20}-\d{1,20}$/;

export function readCursor(): string | null {
  try {
    const v = window.localStorage.getItem(CURSOR_KEY);
    return v && CURSOR.test(v) ? v : null;
  } catch {
    return null;
  }
}

function keepCursor(cursor: string | null): void {
  try {
    if (cursor && CURSOR.test(cursor)) window.localStorage.setItem(CURSOR_KEY, cursor);
  } catch {
    /* fine: this page remembers */
  }
}

async function loop(signal: AbortSignal): Promise<void> {
  if (!(await desktopInfo())) return;
  const device = desktopDeviceId();
  let after = readCursor();
  while (!signal.aborted) {
    try {
      const { items, cursor } = await notificationsApi.desktopNext(device, after, signal);
      if (signal.aborted) return;
      if (cursor && CURSOR.test(cursor)) {
        after = cursor;
        keepCursor(cursor);
      }
      // Something arrived: the unread number is probably out of date.
      if (items.length) badgesStale();
      for (const item of items) {
        const toast = toastFor(item, looking());
        if (toast) await desktopNotify(toast);
      }
    } catch (e) {
      if (signal.aborted) return;
      const status = (e as { response?: { status?: number } })?.response?.status;
      // Not turned on for this app (or signed out): stop until it is.
      if (status === 404 || status === 401 || status === 403 || status === 400) return;
      await sleep(15_000, signal);
    }
  }
}

/** Start collecting (signed in, inside the desktop app). Safe to call again:
 *  the earlier run is stopped first. Does nothing in a browser. */
export function startDesktopNotifications(): void {
  stopDesktopNotifications();
  const mine = new AbortController();
  run = mine;
  void loop(mine.signal).finally(() => {
    if (run === mine) run = null;
  });
}

export function stopDesktopNotifications(): void {
  run?.abort();
  run = null;
}
