import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { homeApi, type Home } from "@/api/home";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { startingLayout, stillTheirs, tidy, type Widget } from "./layout";

export const layoutKey = (homeId: string) => ["home", "layout", homeId];

/** A person's page as they changed it, or ``null``: as it comes. */
type Page = Widget[] | null;

/**
 * This person's page of this home. Every change is kept at once, one after
 * the other, and each can be undone for as long as Customise is open.
 */
export function useLayout(home: Home, editing: boolean) {
  const qc = useQueryClient();
  const key = useMemo(() => layoutKey(home.id), [home.id]);
  const { data: stored = null, isPending } = useQuery({ queryKey: key, queryFn: () => homeApi.layout(home.id).then(tidy), staleTime: 60_000, refetchOnWindowFocus: "always" });
  const saved = useMemo(() => stillTheirs(home, stored), [home, stored]);
  const widgets = useMemo(() => saved ?? startingLayout(home), [saved, home]);
  const [steps, setSteps] = useState<Page[]>([]);
  useEffect(() => {
    // The whole page is saved at once: begin from what is there now, or a change here would undo one made on the phone.
    if (editing) void qc.invalidateQueries({ queryKey: key });
    else setSteps([]);
  }, [editing, qc, key]);

  // The last one asked for wins; the ones between needn't be sent at all.
  const next = useRef<{ page: Page } | null>(null);
  const busy = useRef(false);
  const send = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      while (next.current) {
        const { page } = next.current;
        next.current = null;
        await (page ? homeApi.saveLayout(home.id, page) : homeApi.resetLayout(home.id));
      }
    } catch (e) {
      next.current = null;
      toast.error(apiErrorMessage(e, "Couldn't save your page. Try again."));
      void qc.invalidateQueries({ queryKey: key });
    } finally {
      busy.current = false;
    }
  }, [home.id, key, qc]);
  const put = useCallback(
    (page: Page) => {
      // (One still on its way from the server is from before this.)
      void qc.cancelQueries({ queryKey: key });
      qc.setQueryData(key, page);
      next.current = { page };
      void send();
    },
    [key, qc, send],
  );
  const change = (page: Page) => {
    setSteps((all) => [...all.slice(-30), saved]);
    put(page);
  };
  const undo = () => {
    if (steps.length === 0) return;
    setSteps(steps.slice(0, -1));
    put(steps[steps.length - 1]);
  };
  return { widgets, own: saved !== null, ready: !isPending, change, undo, canUndo: steps.length > 0 };
}
export type HomeLayout = ReturnType<typeof useLayout>;
