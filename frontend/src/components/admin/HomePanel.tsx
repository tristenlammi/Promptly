import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { homeAdminApi } from "@/api/home";
import { Rows, Switch } from "@/settings/parts";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

/** Whether people have a Home page. Whose home is whose, and what's in it, isn't shown to admins. */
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
    <Rows hint="Nobody outside a home sees its devices, admins included.">
      <Switch
        at="home-on"
        title="Home is on"
        detail="Lights, speakers and doors, from a Home Assistant people already have. Turn it on, open Home, and connect it there."
        checked={settings?.enabled ?? false}
        disabled={!settings || toggle.isPending}
        onChange={(on) => toggle.mutate(on)}
      />
    </Rows>
  );
}
