import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { Home } from "@/api/home";
import { homeAutomationsApi, type HomeAutomation } from "@/api/homeAutomations";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { reachable, useDo } from "../act";

export const AUTOMATIONS_KEY = (homeId: string) => ["home", "automations", homeId];

/** A home's automations, and running one: everyone in the home can. */
export function useAutomations(home: Home) {
  const qc = useQueryClient();
  const { careful } = useDo();
  const key = AUTOMATIONS_KEY(home.id);
  const { data } = useQuery({ queryKey: key, queryFn: () => homeAutomationsApi.list(home.id), refetchInterval: 20_000, enabled: home.boxes.length > 0 });
  const again = () => void qc.invalidateQueries({ queryKey: key });
  const go = async (a: HomeAutomation, sure = false) => {
    const r = await homeAutomationsApi.run(home.id, a.id, sure);
    if (r.ok) toast.success(r.words);
    else toast.error(r.words);
    again();
  };
  const run = useMutation({ mutationFn: (a: HomeAutomation) => go(a), onError: (e) => toast.error(apiErrorMessage(e, "That didn't run. Try again.")) });
  const turn = useMutation({
    mutationFn: (a: HomeAutomation) => homeAutomationsApi.save(home.id, a.id, { enabled: !a.enabled }),
    onSuccess: again,
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't change that.")),
  });
  return {
    list: data?.automations ?? [],
    canEdit: data?.can_edit ?? false,
    ready: data !== undefined,
    busy: run.isPending ? run.variables?.id : undefined,
    turning: turn.isPending,
    turn: (a: HomeAutomation) => turn.mutate(a),
    run: (a: HomeAutomation, el?: Element | null) => {
      if (!reachable({ online: home.boxes.some((b) => b.online) }, el)) return;
      if (a.opens) careful({ title: a.name, say: "This automation unlocks or opens something.", verb: "Run", hold: "Hold to run", allowed: true, run: () => go(a, true) });
      else run.mutate(a);
    },
  };
}
export type Automations = ReturnType<typeof useAutomations>;
