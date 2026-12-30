import { useEffect } from "react";

import { roomsApi } from "@/api/rooms";
import { useAuthStore } from "@/store/authStore";

/** How long without a touch, key or scroll before "looking at this chat" lapses. */
const IDLE_MS = 2 * 60_000;

/** This tab's name: each tab and the phone app speak for themselves. */
function deviceName(): string {
  const make = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  try {
    const have = sessionStorage.getItem("promptly:rooms:device");
    if (have) return have;
    const id = make();
    sessionStorage.setItem("promptly:rooms:device", id);
    return id;
  } catch {
    return make();
  }
}

/**
 * The chat you're looking at sends you no notifications. Only while this
 * window is on screen, focused and you've touched it lately: a tab left open
 * on a desk, or a phone that locked, must not hold them back. Said every 10
 * seconds; the server forgets it after 25.
 */
export function usePresence(roomId: string | null, nth = 0) {
  useEffect(() => {
    // The second chat of somebody you talk with in two apps speaks apart.
    const device = nth ? `${deviceName()}-${nth}` : deviceName();
    let lastActive = Date.now();
    let said: string | null = null;
    const looking = () => document.visibilityState === "visible" && document.hasFocus() && Date.now() - lastActive < IDLE_MS;
    const send = () => {
      const now = looking() ? roomId : null;
      if (now === null && said === null) return;
      said = now;
      if (now === null) roomsApi.presenceGone(device, useAuthStore.getState().accessToken);
      else void roomsApi.presence(now, device).catch(() => undefined);
    };
    const active = () => {
      const was = looking();
      lastActive = Date.now();
      if (!was) send();
    };
    send();
    const timer = window.setInterval(send, 10_000);
    const moves = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const m of moves) window.addEventListener(m, active, { passive: true });
    window.addEventListener("focus", active);
    window.addEventListener("blur", send);
    window.addEventListener("pagehide", send);
    document.addEventListener("visibilitychange", send);
    return () => {
      window.clearInterval(timer);
      for (const m of moves) window.removeEventListener(m, active);
      window.removeEventListener("focus", active);
      window.removeEventListener("blur", send);
      window.removeEventListener("pagehide", send);
      document.removeEventListener("visibilitychange", send);
      if (said !== null) roomsApi.presenceGone(device, useAuthStore.getState().accessToken);
    };
  }, [roomId, nth]);
}
