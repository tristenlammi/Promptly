import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { computerModelsApi, type AsleepComputer, type OpenComputer } from "@/api/computerModels";
import { desktopInfo } from "@/lib/desktop";
import { useAuthStore } from "@/store/authStore";

export const COMPUTERS_KEY = ["computer-models", "projects"];
const LAST_KEY = "promptly.projects.computer";

/** The person's computers whose projects can be opened now. None inside the
 *  desktop app with Projects turned on, which has its own beside this page.
 *  `watching`: the person looks at the list, where one that comes on is soon seen. */
export function useOpenComputers(watching = false): { computers: OpenComputer[]; asleep: AsleepComputer[]; known: boolean } {
  const signedIn = useAuthStore((s) => !!s.user);
  const [outside, setOutside] = useState(false);
  useEffect(() => {
    let live = true;
    void desktopInfo().then((info) => {
      if (live) setOutside(!info?.projects);
    });
    return () => {
      live = false;
    };
  }, []);
  const { data } = useQuery({
    queryKey: COMPUTERS_KEY,
    queryFn: computerModelsApi.projects,
    enabled: signedIn && outside,
    staleTime: 15_000,
    refetchInterval: watching ? 10_000 : 60_000,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  return { computers: data?.computers ?? NONE, asleep: data?.asleep ?? NONE, known: data !== undefined };
}
const NONE: never[] = [];

/** The computer looked at last, on this device. */
export function lastComputer(): string | null {
  try {
    return window.localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

export function rememberComputer(id: string): void {
  try {
    window.localStorage.setItem(LAST_KEY, id);
  } catch {
    /* private window: they are in another order next time */
  }
}

/** The app that made a page, out of the page's address: a new one means it was updated. */
export function buildOf(page: string): string {
  return page.split("/").at(-2) ?? "";
}
