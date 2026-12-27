import { useEffect, useRef, useState } from "react";
import { isAway } from "@/lib/away";
import { sheetOf, useBrowserMode, useLook, wear } from "./looks";
import { useRoute } from "./router";

export type ThemeChoice = "system" | "light" | "dark";

function systemDark(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function useSystemDark(): boolean {
  const [dark, setDark] = useState(systemDark);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const on = () => setDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return dark;
}

/** Is the browser dark, whichever side shows? */
export function useBrowserDark(): boolean {
  const mode = useBrowserMode();
  const os = useSystemDark();
  return mode === "dark" || (mode !== "light" && os);
}

/** One look melts into the next, where the person chooses it. */
function melt(change: () => void) {
  const still = typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (still || typeof document.startViewTransition !== "function") return change();
  document.startViewTransition(change);
}

/** Gives the page the colours of the side it shows (`looks.ts`), light or dark (`<html data-theme>`). */
export function ThemeController() {
  const { side, colours, mode } = useLook();
  const os = useSystemDark();
  const choosing = useRoute().name === "settings";
  const was = useRef({ side, first: true });

  useEffect(() => {
    // On another device it is as light or dark as Promptly there, which says so (away.tsx).
    const away = isAway();
    const dark = mode === "dark" || (mode !== "light" && os);
    const apply = () => {
      if (!away) document.documentElement.dataset.theme = dark ? "dark" : "light";
      wear(colours);
    };
    const chosen = choosing && !was.current.first && was.current.side === side;
    was.current = { side, first: false };
    if (chosen) melt(apply);
    else apply();
    if (away) return;
    try {
      localStorage.setItem("pp.theme", mode);
      localStorage.setItem("pp.look", sheetOf(colours));
    } catch {
      // Private mode: the first paint just uses the default.
    }
  }, [side, colours, mode, os, choosing]);

  return null;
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
