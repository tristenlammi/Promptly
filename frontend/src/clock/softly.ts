/**
 * A soft timer on an Android phone that has Promptly's app: the app buzzes, as
 * it can with the screen off, and the page keeps quiet. It hears of the timer
 * from the server; without a connection the page hands it over directly
 * (``SoftTimerActivity.kt``), from the press that started it.
 */
import { hasAndroidRest, openHandoff } from "@/rtc/voice/androidApp";

import { useClock, type Timer } from "./store";

const offline = () => useClock.getState().trouble === "offline" || (typeof navigator !== "undefined" && navigator.onLine === false);
/** Timers this page gave to the app itself. */
const handed = new Set<string>();
/** The most the app takes from a page (``Clock.SOFT_LONGEST_MS``). */
const LONGEST = 15 * 60_000;

/** ``ms`` 0 takes it back. */
export function handOver(t: Timer, ms: number): void {
  if (!hasAndroidRest() || ms > LONGEST) return;
  if (ms ? !offline() : !handed.has(t.id)) return;
  if (ms) handed.add(t.id);
  else handed.delete(t.id);
  const q = new URLSearchParams({ id: t.id, ms: String(Math.round(ms)), label: t.label });
  openHandoff(`intent://clock/soft?${q.toString()}#Intent;scheme=promptly;package=org.promptly.app;end`);
}

/** This phone's own Clock says it: the page needn't. */
export function theAppBuzzes(t: Timer): boolean {
  return hasAndroidRest() && (handed.has(t.id) || (t.sent && useClock.getState().phones.some((p) => p.soft)));
}
