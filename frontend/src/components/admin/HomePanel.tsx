import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { House } from "lucide-react";

import { homeAdminApi } from "@/api/home";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { SettingsCard } from "./SettingsCard";

/** Admin → Home: whether people have a Home page. Whose home is whose, and what's in it, isn't shown to admins. */
export function HomePanel() {
  const qc = useQueryClient();
  const key = ["home", "admin", "settings"];
  const { data: settings } = useQuery({ queryKey: key, queryFn: homeAdminApi.settings });
  const toggle = useMutation({
    mutationFn: homeAdminApi.setEnabled,
    onSuccess: (row) => {
      qc.setQueryData(key, row);
      void qc.invalidateQueries({ queryKey: ["home", "available"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "That didn't work. Try again.")),
  });
  return (
    <SettingsCard title="Promptly Home" icon={<House className="h-4 w-4" />}>
      <label className="flex items-start justify-between gap-4">
        <span className="text-sm">
          <span className="font-medium text-[var(--text)]">Turn on Promptly Home</span>
          <span className="mt-0.5 block text-[var(--text-muted)]">
            A Home page for the lights, speakers and doors in people's own home, from a Home Assistant they already run. Turn it on, open Home, and connect it with its address and an access token. Nothing is downloaded or installed. Nobody outside a home sees its devices, admins included.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label="Turn on Promptly Home"
          className="mt-1 h-5 w-5 accent-[var(--accent)]"
          checked={settings?.enabled ?? false}
          disabled={!settings || toggle.isPending}
          onChange={(e) => toggle.mutate(e.target.checked)}
        />
      </label>
    </SettingsCard>
  );
}
