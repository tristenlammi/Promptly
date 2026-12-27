import { create } from "zustand";
import { persist } from "zustand/middleware";

import { desktopLook } from "@/lib/desktop";
import { coloursOf, type Colours } from "@/theme/palette";
import { keep, readKept, wear } from "@/theme/wear";

export type Theme = "light" | "dark" | "system";

interface ThemeState {
  theme: Theme;
  /** Which theme, or the person's own colours. It is the account's; this is the copy here. */
  colours: Colours;
  setTheme: (theme: Theme) => void;
  setColours: (colours: Colours) => void;
  /** Resolves "system" to the currently-preferred OS theme. */
  resolved: () => "light" | "dark";
}

function systemPrefersDark(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** A page inside the desktop app's browser looks as that app does, whatever is chosen here. */
let told: { mode: "light" | "dark"; colours?: Colours } | null = null;

export function tellTheme(mode: "light" | "dark", colours?: Colours): void {
  told = { mode, colours };
  applyTheme();
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      theme: "dark",
      colours: coloursOf(readKept()),
      setTheme: (theme) => set({ theme }),
      setColours: (colours) => {
        keep(colours);
        set({ colours });
      },
      resolved: () => {
        if (told) return told.mode;
        const t = get().theme;
        if (t === "system") return systemPrefersDark() ? "dark" : "light";
        return t;
      },
    }),
    { name: "promptly.theme", partialize: (s) => ({ theme: s.theme }) }
  )
);

/** Apply the resolved theme to <html>. Call on app mount and on theme change. */
export function applyTheme(): void {
  const { resolved, colours } = useThemeStore.getState();
  const dark = resolved() === "dark";
  document.documentElement.classList.toggle("dark", dark);
  const now = told?.colours ?? colours;
  wear(now);
  // The desktop app draws the row above the page, which wears the same.
  if (!told) void desktopLook({ dark, colours: now });
}
