/**
 * What your other devices do (``GET /api/clock/events``): the stream says
 * only "ask again", and the answer comes through ``sync``. The pattern of
 * ``notes/live.ts``. One stream however many parts of the page want it, and
 * none while the page is hidden with nothing running in it.
 */
import { useEffect } from "react";

import { API_BASE_URL, authHeader, refreshAccessToken } from "@/api/client";

import { sync, tidy } from "./store";

const STALL_MS = 50_000; // the server pings every 20 s

function stream(): () => void {
  let over = false;
  let controller: AbortController | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;
  let lastByte = Date.now();
  const watchdog = setInterval(() => {
    if (Date.now() - lastByte > STALL_MS) {
      lastByte = Date.now();
      controller?.abort();
    }
  }, 10_000);

  const connect = async () => {
    controller = new AbortController();
    lastByte = Date.now();
    const open = () => fetch(`${API_BASE_URL}/clock/events`, { headers: { ...authHeader(), Accept: "text/event-stream" }, signal: controller?.signal });
    try {
      let resp = await open();
      if (resp.status === 401 && (await refreshAccessToken())) resp = await open();
      if (!resp.ok || !resp.body) throw new Error(`Clock stream failed (${resp.status})`);
      tries = 0;
      // Whatever happened before it was open.
      void sync();
      const reader = resp.body.getReader();
      const text = new TextDecoder();
      let buffer = "";
      while (!over) {
        const { value, done } = await reader.read();
        if (done) break;
        lastByte = Date.now();
        const frames = (buffer + text.decode(value, { stream: true })).split("\n\n");
        buffer = frames.pop() ?? "";
        if (frames.some((f) => f.includes("data:") && f.includes('"clock"'))) void sync();
      }
    } catch {
      // Expected: navigation, sleep, no connection.
    }
    if (!over) retry = setTimeout(() => void connect(), Math.min(1000 * 2 ** tries++, 30_000));
  };
  void connect();
  return () => {
    over = true;
    controller?.abort();
    clearTimeout(retry);
    clearInterval(watchdog);
  };
}

let wanted = 0;
let stop: (() => void) | null = null;

/** Keeps in step with your other devices while this is on the page. */
export function useClockLive(on = true) {
  useEffect(() => {
    if (!on) return;
    if (wanted++ === 0) stop = stream();
    tidy();
    const back = () => {
      if (document.visibilityState !== "visible") return;
      tidy();
      void sync();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", back);
      if (--wanted === 0) {
        stop?.();
        stop = null;
      }
    };
  }, [on]);
}
