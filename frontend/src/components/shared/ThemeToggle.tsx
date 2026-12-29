import { useEffect } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

import { applyTheme, useThemeStore, type Theme } from "@/store/themeStore";
import { chooseTheme } from "@/theme/choose";

import { Segmented } from "./Segmented";

const OPTIONS: Array<{ value: Theme; icon: typeof Sun; label: string }> = [
  { value: "light", icon: Sun, label: "Light" },
  { value: "dark", icon: Moon, label: "Dark" },
  { value: "system", icon: Monitor, label: "System" },
];

/** Apply the chosen theme, and follow the OS when it's "system". Mount
 *  once somewhere always on screen (the sidebar footer) — the toggle
 *  itself may live in a closed menu. */
export function useThemeSync() {
  const theme = useThemeStore((s) => s.theme);

  useEffect(() => {
    applyTheme();
  }, [theme]);

  // Also re-apply when the OS preference changes (if user picked "system").
  useEffect(() => {
    if (theme !== "system") return;
    const mql = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = () => applyTheme();
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, [theme]);
}

export function ThemeToggle() {
  const theme = useThemeStore((s) => s.theme);
  useThemeSync();

  return (
    <Segmented
      size="sm"
      label="Colour theme"
      value={theme}
      onChange={(mode) => chooseTheme({ mode })}
      options={OPTIONS.map(({ value, icon: Icon, label }) => ({ value, name: label, label: <Icon className="h-4 w-4" /> }))}
    />
  );
}
