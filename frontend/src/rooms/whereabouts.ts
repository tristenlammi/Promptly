/**
 * Where you are, from this device. Asked for only when you tap something that
 * needs it. While you're sharing it with a chat and this page is open, the
 * page sends it along; the Promptly app on a phone does so with the page shut.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { apiClient } from "@/api/client";
import { liveOf, roomsApi, type LiveMeta, type Message, type MyLive } from "@/api/rooms";

export const MY_LIVE_KEY = ["rooms", "my-live"] as const;
const EVERY_MS = 20_000;

export interface Fix {
  lat: number;
  lon: number;
}

/** Is it still going on? */
export function isLive(l: Pick<LiveMeta, "until" | "ended_at"> | null, now = Date.now()): boolean {
  return !!l && !l.ended_at && Date.parse(l.until) > now;
}

/** Why it can't be had, in words for a person. */
export function whyNot(err: unknown): string {
  if (typeof window !== "undefined" && !window.isSecureContext) return "Your browser only tells where you are to a safe address (https). The Promptly app on your phone can.";
  const code = (err as GeolocationPositionError | undefined)?.code;
  if (code === 1) return "Promptly isn't allowed to know where you are. You can change that in your browser's or phone's settings.";
  return "Your device couldn't tell where it is just now. Try again.";
}

export function whereAmI(): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("no geolocation"));
    navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }), reject, { enableHighAccuracy: true, maximumAge: 20_000, timeout: 15_000 });
  });
}

/** What you're sharing right now, in any chat. */
export function useMyLive(): MyLive[] {
  const { data } = useQuery({ queryKey: MY_LIVE_KEY, queryFn: roomsApi.myLive, staleTime: 60_000, refetchInterval: 120_000 });
  const now = Date.now();
  return (data ?? []).filter((l) => Date.parse(l.until) > now);
}

/** A message of yours that starts or ends sharing changes that list. */
export function noteMyLive(qc: ReturnType<typeof useQueryClient>, m: Message, meId: string | undefined) {
  if (m.author_id === meId && liveOf(m)) void qc.invalidateQueries({ queryKey: MY_LIVE_KEY });
}

/** Send where you are while something of yours is on. */
export function useSendWhere(on: boolean) {
  useEffect(() => {
    if (!on || !navigator.geolocation) return;
    let last = 0;
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const now = Date.now();
        if (now - last < EVERY_MS) return;
        last = now;
        const { latitude: lat, longitude: lon, heading, speed } = p.coords;
        void apiClient.post("/maps/live", { lat, lon, ...(heading !== null && Number.isFinite(heading) ? { heading } : {}), ...(speed !== null && Number.isFinite(speed) ? { speed } : {}) }).catch(() => undefined);
      },
      () => undefined,
      { enableHighAccuracy: true, maximumAge: 10_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [on]);
}
