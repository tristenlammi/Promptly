/**
 * What the page does differently inside Promptly for desktop (`lib/desktop.ts`).
 * In a browser `desktopInfo()` is null and none of this runs.
 *
 *  - collects this install's notifications and shows them as toasts
 *    (`lib/desktopNotifications.ts`; off until turned on in Account →
 *    Notifications, and then under this device's own switch);
 *  - keeps the unread number on the taskbar button: what arrived for you
 *    in Rooms, Mail and Porch (the sidebar's own counts, `GET /api/badges`);
 *  - goes where a clicked toast points, without a reload;
 *  - gives the app's own vault its place, so there is one vault in the app;
 *  - keeps things for the app's browser side, which has no sign-in of its
 *    own (`lib/desktopKeep.ts`).
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { badgesApi } from "@/api/badges";
import { BADGES_KEY } from "@/hooks/useNavBadges";
import { desktopBadge, desktopInfo, desktopVault, desktopVaultLeft, onDesktopOpen } from "@/lib/desktop";
import { offerKeeping } from "@/lib/desktopKeep";
import { startDesktopNotifications, stopDesktopNotifications } from "@/lib/desktopNotifications";

/** The apps whose numbers mean "something arrived" (Tasks' is "due today"). */
export const DESKTOP_BADGE_APPS = ["rooms", "mail", "porch"] as const;

/** The one number for the taskbar. */
export function desktopUnread(counts: Record<string, number> | undefined): number {
  if (!counts) return 0;
  let total = 0;
  for (const app of DESKTOP_BADGE_APPS) {
    const n = Math.floor(Number(counts[app]) || 0);
    if (n > 0) total += n;
  }
  return total;
}

export function useDesktopApp(userId: string | undefined): void {
  const navigate = useNavigate();
  const [inApp, setInApp] = useState(false);

  useEffect(() => {
    let live = true;
    void desktopInfo().then((info) => {
      if (live) setInApp(info !== null);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!inApp) return;
    return onDesktopOpen((path) => navigate(path));
  }, [inApp, navigate]);

  useEffect(() => (inApp && userId ? offerKeeping() : undefined), [inApp, userId]);

  // Signed out, or somebody else signed in: the last one's vault doesn't stay open.
  const last = useRef(userId);
  useEffect(() => {
    if (last.current && last.current !== userId) void desktopVaultLeft();
    last.current = userId;
  }, [userId]);

  // The app's vault has its place here (pages/DesktopVaultPage.tsx), once someone is signed in.
  useEffect(() => {
    if (inApp && userId && window.location.pathname !== "/vault") void desktopVault(null);
  }, [inApp, userId]);

  useEffect(() => {
    if (!inApp || !userId) return;
    startDesktopNotifications();
    return () => {
      stopDesktopNotifications();
      void desktopBadge(0);
    };
  }, [inApp, userId]);

  const { data } = useQuery({
    // Under the sidebar's key, so the same "something changed" refreshes it.
    queryKey: [...BADGES_KEY, "desktop"],
    queryFn: () => badgesApi.get(DESKTOP_BADGE_APPS),
    enabled: inApp && Boolean(userId),
    staleTime: 15_000,
    refetchInterval: 60_000,
    // The window is often in the tray: that's when the number matters.
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const unread = desktopUnread(data);
  useEffect(() => {
    if (inApp && userId) void desktopBadge(unread);
  }, [inApp, userId, unread]);
}
