/**
 * Promptly for Android has a browser of its own, a native screen beside this
 * page. This is the page's half of going there and back
 * (android/app/src/main/java/org/promptly/sync/browser/Sides.kt is the other).
 */
import { useEffect, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { launchedAppKey } from "@/lib/appLaunch";
import { phoneKey } from "@/maps/phoneLocation";
import { openHandoff } from "@/rtc/voice/androidApp";

const KEY = "promptly.android.browser";
/** Runs before the router tidies the address, like captureAppCaps(). */
function capture(): void {
  try {
    const caps = new URLSearchParams(window.location.search).get("caps");
    if (caps === null) return;
    if (caps.split(",").includes("browser")) window.localStorage.setItem(KEY, "1");
    else window.localStorage.removeItem(KEY);
  } catch {
    /* no storage: no switch */
  }
}
capture();

/** This window is Promptly itself, opened by an app that has the browser. */
export function hasPhoneBrowser(): boolean {
  try {
    return /android/i.test(navigator.userAgent) && launchedAppKey() === "promptly" && window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

const OFF = "promptly.android.switch.off";
const heard = new Set<() => void>();
const listen = (f: () => void) => {
  heard.add(f);
  return () => void heard.delete(f);
};

function switchOn(): boolean {
  try {
    return hasPhoneBrowser() && window.localStorage.getItem(OFF) !== "1";
  } catch {
    return false;
  }
}

/** Whether the switch to the browser is wanted on this phone (Settings, Interface). Kept here, not
 *  with the account: another phone may well have it. */
export function useSwitchOn(): boolean {
  return useSyncExternalStore(listen, switchOn);
}

export function setSwitchOn(on: boolean): void {
  try {
    if (on) window.localStorage.removeItem(OFF);
    else window.localStorage.setItem(OFF, "1");
  } catch {
    return;
  }
  heard.forEach((f) => f());
}

let strips = 0;
/** The page's own strip with the switch says it is there, so the menu needn't have one too. Pages
 *  that fill the phone (Maps, Rooms) have none. */
export function holdStrip(): () => void {
  strips++;
  heard.forEach((f) => f());
  return () => {
    strips--;
    heard.forEach((f) => f());
  };
}
export function useStrip(): boolean {
  return useSyncExternalStore(listen, () => strips > 0);
}

let place = "/chat";
/** Where Promptly was when Projects was opened over it. */
export function lastPlace(): string {
  return place;
}

/** Goes to the browser. It is told which side is showing, and where, so it can come back to either.
 *  Any site can open this address, so the app only believes it with the key it gave this page. */
export function openPhoneBrowser(side: "promptly" | "projects", projects: boolean): void {
  const q = new URLSearchParams({ side, projects: projects ? "1" : "0", at: window.location.pathname + window.location.search });
  const key = phoneKey();
  if (key) q.set("key", key);
  openHandoff(`intent://browser?${q.toString()}#Intent;scheme=promptly;package=org.promptly.app;end`);
}

/** Keeps [lastPlace], and does what the browser's switch asks: it opens this page at the address
 *  it is already at, with `#side=…` behind it, so nothing loads anew. */
export function useSides(): void {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const side = /(?:^#|&)side=(promptly|projects)(?:&|$)/.exec(hash)?.[1];
    if (side) {
      if (side === "projects") navigate("/projects", { replace: true });
      else navigate(pathname === "/projects" ? place : pathname + search, { replace: true });
      return;
    }
    if (pathname !== "/projects") place = pathname + search;
  }, [pathname, search, hash, navigate]);
  // The phone's own bar takes the page's colour, as the browser's does: else it changes at every
  // switch in light mode, where Promptly's is terracotta. An item's page still sets its own.
  useEffect(() => {
    if (!hasPhoneBrowser()) return;
    document.querySelectorAll('meta[name="theme-color"][media*="light"]').forEach((m) => m.setAttribute("content", "#FAF9F7"));
  }, []);
}
