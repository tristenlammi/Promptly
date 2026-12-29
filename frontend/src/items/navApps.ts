import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import { authApi } from "@/api/auth";
import { homeApi } from "@/api/home";
import { porchApi } from "@/api/porch";
import type { User } from "@/api/types";
import { extractError } from "@/components/files/helpers";
import { useCanUseAutomations } from "@/hooks/useCanUseAutomations";
import { useOpenComputers } from "@/projects/computers";
import { projectsIsItsOwnApp } from "@/rtc/voice/androidApp";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";

import { itemsApi, type LauncherApp } from "./api";
import { BUILT_IN_APPS, DOCK_MARK, dockIds, inAppOrder, visibleBuiltInApps, visibleCoreApps, type NavApp } from "./builtInApps";
import { itemIcon } from "./itemIcons";

export { BUILT_IN_APPS, type NavApp };

/** The built-in apps this person can open: Porch and Home only when the admin
 *  has them on (the server decides each; the app stays hidden until it says
 *  yes). */
export function useBuiltInApps(): NavApp[] {
  const { data: porch } = useQuery({ queryKey: ["porch", "available"], queryFn: porchApi.available, staleTime: 5 * 60_000 });
  const { data: home } = useQuery({ queryKey: ["home", "available"], queryFn: homeApi.available, staleTime: 5 * 60_000 });
  return useMemo(() => visibleBuiltInApps({ porch, home }), [porch, home]);
}

const fromLauncher = (a: LauncherApp): NavApp => ({ id: a.kind, name: a.name, icon: `/item-icons/${a.kind}-192.png`, glyph: itemIcon(a.icon), to: `/apps/${a.kind}` });

/** Every app this person has, in the order of All apps. ``ready`` once the
 *  added ones are known too. */
export function useAllApps(): { all: NavApp[]; ready: boolean } {
  const hidden = useAuthStore((s) => s.user?.settings?.hidden_nav);
  const canAutomate = useCanUseAutomations();
  const projects = useOpenComputers().computers.length > 0 && !projectsIsItsOwnApp();
  const builtIn = useBuiltInApps();
  const { data: launcher, isError } = useQuery({ queryKey: ["apps-launcher"], queryFn: itemsApi.launcher, staleTime: 60_000 });
  const all = useMemo(
    () => inAppOrder([...visibleCoreApps({ hidden, canAutomate, projects }), ...builtIn, ...(launcher ?? []).map(fromLauncher)]),
    [hidden, canAutomate, projects, builtIn, launcher],
  );
  return { all, ready: !!launcher || isError };
}

/**
 * The apps in this person's dock (``settings.nav_apps``), in order. Apps they
 * no longer have are skipped. ``pinned`` is the list of ids as it stands.
 */
export function useNavApps() {
  const saved = useAuthStore((s) => s.user?.settings?.nav_apps);
  // The apps' own colours, unless the person picked plain icons.
  const iconStyle = useAuthStore((s) => s.user?.settings?.nav_app_icons) ?? "color";
  const patchSettings = useAuthStore((s) => s.patchSettings);
  const setUser = useAuthStore((s) => s.setUser);
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const waiting = useRef<string[] | null>(null);
  const { all } = useAllApps();
  const pinned = useMemo(() => dockIds(saved), [saved]);
  const apps = useMemo(() => pinned.map((id) => all.find((a) => a.id === id)).filter((a): a is NavApp => Boolean(a)), [pinned, all]);

  const save = async (next: string[]) => {
    const list = [DOCK_MARK, ...next];
    patchSettings({ nav_apps: list });
    // One at a time: a quicker second change goes after the first, and isn't
    // undone by its reply.
    if (sending.current) {
      waiting.current = list;
      return;
    }
    sending.current = true;
    setSaving(true);
    let good = saved;
    try {
      let user: User | null = null;
      for (let now: string[] | null = list; now; now = waiting.current) {
        waiting.current = null;
        user = await authApi.updatePreferences({ nav_apps: now });
        good = user.settings?.nav_apps;
      }
      if (user) setUser(user);
    } catch (err) {
      waiting.current = null;
      patchSettings({ nav_apps: good });
      toast.error(extractError(err));
    } finally {
      sending.current = false;
      setSaving(false);
    }
  };

  const toggle = (id: string) => save(pinned.includes(id) ? pinned.filter((k) => k !== id) : [...pinned, id]);

  /** Put the dock's apps in this order. Ones that can't be shown right now
   *  (an app that's gone) keep their place at the end. */
  const reorder = (ids: string[]) => save([...ids, ...pinned.filter((k) => !ids.includes(k))]);

  const setIconStyle = async (style: "line" | "color") => {
    const previous = iconStyle;
    patchSettings({ nav_app_icons: style });
    try {
      setUser(await authApi.updatePreferences({ nav_app_icons: style }));
    } catch (err) {
      patchSettings({ nav_app_icons: previous });
      toast.error(extractError(err));
    }
  };

  return { pinned, apps, toggle, reorder, saving, iconStyle, setIconStyle };
}
