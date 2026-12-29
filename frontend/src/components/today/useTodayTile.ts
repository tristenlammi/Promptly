import { useQueryClient } from "@tanstack/react-query";

import { authApi } from "@/api/auth";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

/** One app's tile on Today, on or off: the switch for that app's own settings. */
export function useTodayTile(key: string) {
  const qc = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const patchSettings = useAuthStore((s) => s.patchSettings);
  const hidden = user?.settings?.today_hidden ?? [];
  const set = async (on: boolean) => {
    const today_hidden = [...hidden.filter((k) => k !== key), ...(on ? [] : [key])];
    patchSettings({ today_hidden });
    try {
      await authApi.updatePreferences({ today_hidden });
      void qc.invalidateQueries({ queryKey: ["today"] });
    } catch (e) {
      patchSettings({ today_hidden: hidden });
      toast.error(apiErrorMessage(e, "Couldn't save that."));
    }
  };
  return { ready: !!user, shown: !hidden.includes(key), set: (on: boolean) => void set(on) };
}
