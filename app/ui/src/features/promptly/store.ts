import { useEffect } from "react";
import { create } from "zustand";
import { navigate } from "@/app/router";
import { getShell, type PpPromptly, type PpPromptlyState } from "@/lib/shell";

/** What the shell last said of the Promptly side. Null in a browser tab, and in a shell without one.
 *  `alone`: the settings are open by themselves, and where Projects was before that. */
export const usePromptlyStore = create<{ state: PpPromptlyState | null; alone: { back: string } | null }>(() => ({ state: null, alone: null }));

/** Is Projects on? In a browser tab, and on another device, there is nothing else. */
export const useProjectsOn = (): boolean => usePromptlyStore((s) => s.state?.projects_on ?? true);
export const projectsOn = (): boolean => usePromptlyStore.getState().state?.projects_on ?? true;

/** Shows the app's own settings, from any side. From Promptly or the browser they stand by
 *  themselves, not in Projects, which keeps the place it was at (`leaveAppSettings`). */
export function openAppSettings(section = "general", byThemselves = true) {
  const { alone } = usePromptlyStore.getState();
  if (byThemselves && !(alone && location.hash.startsWith("#/settings"))) usePromptlyStore.setState({ alone: { back: location.hash } });
  navigate({ name: "settings", section });
  void promptly()?.show(false);
}

/** Back to where Projects was. */
export function leaveAppSettings() {
  const { alone } = usePromptlyStore.getState();
  if (!alone) return;
  usePromptlyStore.setState({ alone: null });
  if (location.hash.startsWith("#/settings")) location.hash = alone.back.startsWith("#/settings") ? "#/" : alone.back || "#/";
}

/** The shell's calls for the Promptly side, when it has them. */
export function promptly(): PpPromptly | null {
  return getShell()?.promptly ?? null;
}

/** Keeps the store with what the shell says. Mounted once, in the strip. */
export function useFollowPromptly(): PpPromptlyState | null {
  useEffect(() => {
    const p = promptly();
    if (!p) return;
    let live = true;
    let told = false;
    const on = (e: WindowEventMap["pp-shell:promptly"]) => {
      told = true;
      usePromptlyStore.setState({ state: e.detail });
    };
    const settings = (e: WindowEventMap["pp-shell:settings"]) => {
      const { state, alone } = usePromptlyStore.getState();
      // "Settings…" in a Mac's menu while Projects shows: in Projects, as with its own key.
      openAppSettings(e.detail, e.detail !== "general" || !!alone || !!state?.showing || state?.projects_on === false);
    };
    window.addEventListener("pp-shell:promptly", on);
    window.addEventListener("pp-shell:settings", settings);
    // What was told meanwhile is newer than this answer.
    p.state().then(
      (state) => live && !told && usePromptlyStore.setState({ state }),
      () => {},
    );
    return () => {
      live = false;
      window.removeEventListener("pp-shell:promptly", on);
      window.removeEventListener("pp-shell:settings", settings);
      usePromptlyStore.setState({ state: null });
    };
  }, []);
  return usePromptlyStore((s) => s.state);
}
