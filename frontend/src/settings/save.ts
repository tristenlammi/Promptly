import { useRef, useState } from "react";

import { authApi } from "@/api/auth";
import type { UserSettings } from "@/api/types";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

type Prefs = Parameters<typeof authApi.updatePreferences>[0];

/**
 * Saves what the person sets about themselves (``users.settings``), at once:
 * it shows first, and goes back with a word if the server says no. The same
 * on every device.
 *
 *   const { settings, save, busy } = usePrefs();
 *   <Switch checked={settings.x !== false} onChange={(x) => void save({ x })} />
 */
export function usePrefs() {
  const settings = useAuthStore((s) => s.user?.settings) ?? ({} as UserSettings);
  const patch = useAuthStore((s) => s.patchSettings);
  const setUser = useAuthStore((s) => s.setUser);
  const [busy, setBusy] = useState(false);
  const turn = useRef(0);

  /** ``show``: how it looks meanwhile, where that isn't what is sent ("" clears a setting). */
  const save = async (change: Prefs, show: Partial<UserSettings> = change as Partial<UserSettings>): Promise<boolean> => {
    const mine = ++turn.current;
    const now = (useAuthStore.getState().user?.settings ?? {}) as Record<string, unknown>;
    const before = Object.fromEntries(Object.keys(show).map((k) => [k, now[k]])) as Partial<UserSettings>;
    patch(show);
    setBusy(true);
    try {
      const user = await authApi.updatePreferences(change);
      // A quicker second change mustn't be undone by the first one's answer.
      if (mine === turn.current) setUser(user);
      return true;
    } catch (e) {
      patch(before);
      toast.error(apiErrorMessage(e, "Couldn't save that. Try again."));
      return false;
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };
  return { settings, save, busy };
}
