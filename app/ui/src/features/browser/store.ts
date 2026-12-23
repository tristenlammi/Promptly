import { useEffect } from "react";
import { create } from "zustand";
import { getShell, shellError, type PpWebState } from "@/lib/shell";
import { toast } from "@/components/ui";

/** THROWAWAY TEST: the browser side of the desktop app. What the shell last said of it. */
export const useWebStore = create<{ state: PpWebState | null }>(() => ({ state: null }));

export async function web(op: string, args?: Parameters<NonNullable<ReturnType<typeof getShell>>["web"] & {}>[1]) {
  try {
    return await getShell()?.web?.(op, args);
  } catch (e) {
    // Asked again every few seconds.
    if (op === "bookmarks") return undefined;
    toast.error(shellError(e));
    return undefined;
  }
}

/** Keeps the store with what the shell says. Mounted once. */
export function useFollowWeb(): PpWebState | null {
  useEffect(() => {
    if (!getShell()?.web) return;
    const on = (e: WindowEventMap["pp-shell:web"]) => useWebStore.setState({ state: e.detail });
    window.addEventListener("pp-shell:web", on);
    void web("state").then((s) => s && useWebStore.setState((had) => (had.state ? had : { state: s as PpWebState })));
    return () => window.removeEventListener("pp-shell:web", on);
  }, []);
  return useWebStore((s) => s.state);
}
