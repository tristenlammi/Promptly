import { useEffect } from "react";
import { create } from "zustand";
import { getShell, type PpUpdate, type PpUpdateState } from "@/lib/shell";

/** What the shell last said of new versions. Null in a browser tab, and in a shell without it. */
export const useUpdateStore = create<{ state: PpUpdateState | null; later: string | null }>(() => ({ state: null, later: null }));

/** Not now: asked again tomorrow, or at the next start, for an app that is never closed. */
export function later(version: string): void {
  useUpdateStore.setState({ later: version });
  setTimeout(() => useUpdateStore.setState((s) => (s.later === version ? { later: null } : s)), 24 * 60 * 60 * 1000);
}

export function updates(): PpUpdate | null {
  return getShell()?.update ?? null;
}

/** Keeps the store with what the shell says. Mounted once, in the app's page (`app/App.tsx`). */
export function useFollowUpdates(): void {
  useEffect(() => {
    const u = updates();
    if (!u) return;
    let live = true;
    let told = false;
    const on = (e: WindowEventMap["pp-shell:update"]) => {
      told = true;
      useUpdateStore.setState({ state: e.detail });
    };
    window.addEventListener("pp-shell:update", on);
    // What was told meanwhile is newer than this answer.
    u.state().then(
      (state) => live && !told && useUpdateStore.setState({ state }),
      () => {},
    );
    return () => {
      live = false;
      window.removeEventListener("pp-shell:update", on);
    };
  }, []);
}
