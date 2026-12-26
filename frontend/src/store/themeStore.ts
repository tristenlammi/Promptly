import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Theme = "light" | "dark" | "system";

interface ThemeState {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  /** Resolves "system" to the currently-preferred OS theme. */
  resolved: () => "light" | "dark";
}

function systemPrefersDark(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** A page inside the desktop app's browser looks as that app does, whatever is chosen here. */
let told: "light" | "dark" | null = null;

export function tellTheme(to: "light" | "dark"): void {
  told = to;
  applyTheme();
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      theme: "dark",
      setTheme: (theme) => set({ theme }),
      resolved: () => {
        if (told) return told;
        const t = get().theme;
        if (t === "system") return systemPrefersDark() ? "dark" : "light";
        return t;
      },
    }),
    { name: "promptly.theme" }
  )
);

/** Apply the resolved theme to <html>. Call on app mount and on theme change. */
export function applyTheme(): void {
  const resolved = useThemeStore.getState().resolved();
  const root = document.documentElement;
  if (resolved === "dark") root.classList.add("dark");
  else root.classList.remove("dark");
}
