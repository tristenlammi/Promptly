import { useEffect, useState } from "react";
import { isAway } from "@/lib/away";
import { useSettings } from "@/stores/settings";

export type ThemeChoice = "system" | "light" | "dark";

function systemDark(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Applies `Settings.theme` to the page (`<html data-theme>`), following the OS for "system". */
export function ThemeController() {
  const settings = useSettings();
  const choice = (settings?.theme ?? readCachedTheme()) as ThemeChoice;
  const [osDark, setOsDark] = useState(systemDark);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const on = () => setOsDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  useEffect(() => {
    // On another device it looks as Promptly there does, which says so (away.tsx).
    if (isAway()) return;
    const dark = choice === "dark" || (choice !== "light" && osDark);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    try {
      localStorage.setItem("pp.theme", choice);
    } catch {
      // Private mode: the first paint just uses the default.
    }
  }, [choice, osDark]);

  return null;
}

function readCachedTheme(): string {
  try {
    return localStorage.getItem("pp.theme") ?? "system";
  } catch {
    return "system";
  }
}

/** The theme in effect now ("light" or "dark"). */
export function useResolvedTheme(): "light" | "dark" {
  const [t, setT] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  useEffect(() => {
    const obs = new MutationObserver(() =>
      setT(document.documentElement.dataset.theme === "dark" ? "dark" : "light"),
    );
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);
  return t;
}
