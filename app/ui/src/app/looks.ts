import { useMemo } from "react";
import { create } from "zustand";
import { useWebStore } from "@/features/browser/store";
import { usePromptlyStore } from "@/features/promptly/store";
import { isAway } from "@/lib/away";
import { coloursOf, PLAIN, roles, type Colours, type Mode, type Roles } from "@/lib/palette";
import { only } from "@/lib/windows";
import { updateUiSettings, useSettings, useUiSetting } from "@/stores/settings";
import { useRoute } from "./router";

/**
 * How each side of the app looks. They are chosen apart, and the window wears that of the side it
 * shows: Projects' is kept with the app's settings, the Browser's with how it is laid out (so
 * that it is the same on the person's other computers), and Promptly's is its page's own, which
 * says what it wears (`desktop_look`).
 */

/** The colours of the page around this one, on another computer: they are worn here too. */
export const useAround = create<{ colours: Colours | null }>(() => ({ colours: null }));

export type Wearing = "promptly" | "projects" | "browser";
/** "app": as is chosen for the whole app. */
export type Shade = "app" | "system" | Mode;

export const shadeOf = (v: unknown): Shade => (v === "system" || v === "light" || v === "dark" ? v : "app");

export interface SideLook {
  colours: Colours;
  mode: Shade;
}

export function useProjectsLook(): [SideLook, (to: Partial<SideLook>) => void] {
  const kept = useUiSetting<unknown>("look.colours", null);
  const mode = shadeOf(useUiSetting<unknown>("look.mode", null));
  const colours = useMemo(() => coloursOf(kept), [kept]);
  // A merge patch: one's own colours are kept beside the name, and overwritten as a whole.
  return [{ colours, mode }, (to) => updateUiSettings({ look: { ...(to.colours ? { colours: to.colours } : {}), ...(to.mode ? { mode: to.mode } : {}) } })];
}

const BROWSERS = /^browser(-|$)/;
const PROJECTS = /^(projects(-look)?|team|permissions|memory|hooks|mcp|helpers|keyboard)$/;

/** The side whose colours the window wears now. In the settings that is the one they are about. */
export function useWearing(): Wearing {
  const route = useRoute();
  const browser = useWebStore((s) => !!s.state?.showing);
  const promptly = usePromptlyStore((s) => !!s.state?.showing);
  const projects = usePromptlyStore((s) => s.state === null || (s.state.projects_on ?? true));
  if (isAway()) return "projects";
  const own = only();
  if (browser) return "browser";
  if (promptly) return "promptly";
  if (route.name === "settings") {
    if (BROWSERS.test(route.section)) return "browser";
    if (PROJECTS.test(route.section)) return "projects";
    return own ?? (projects ? "projects" : "promptly");
  }
  return own ?? "projects";
}

/** What the window is to wear: which colours, and light, dark or as the computer is. */
export function useLook(): { side: Wearing; colours: Colours; mode: "system" | Mode } {
  const side = useWearing();
  const all = useSettings()?.theme;
  const app: "system" | Mode = all === "light" || all === "dark" ? all : "system";
  const [projects] = useProjectsLook();
  const browser = useWebStore((s) => s.look.colours);
  const shade = useWebStore((s) => s.look.mode);
  const told = usePromptlyStore((s) => s.state?.look);
  const promptly = useMemo(() => ({ colours: told ? coloursOf(told.colours) : PLAIN, mode: told ? (told.dark ? ("dark" as const) : ("light" as const)) : app }), [told, app]);
  const around = useAround((s) => s.colours);
  const mode = (m: Shade) => (m === "app" ? app : m);
  if (around) return { side, colours: around, mode: app };
  if (side === "promptly") return { side, ...promptly };
  if (side === "browser") return { side, colours: browser, mode: mode(shade) };
  return { side, colours: projects.colours, mode: mode(projects.mode) };
}

/** Is the browser dark? Its pages follow it, also while another side shows. */
export function useBrowserMode(): "system" | Mode {
  const all = useSettings()?.theme;
  const shade = useWebStore((s) => s.look.mode);
  return shade !== "app" ? shade : all === "light" || all === "dark" ? all : "system";
}

/** By the names of design/tokens.json: this app's older ones (`--canvas`, `--fg`) point at these. */
const NAMES = (r: Roles, dark: boolean): Record<string, string> => {
  const line = (n: number) => `rgb(${r.line} / ${n})`;
  const tint = (n: number) => `rgb(${r.accentRgb} / ${n})`;
  const over = (n: number) => `color-mix(in srgb, ${r.fg} ${Math.round(n * 100)}%, transparent)`;
  return {
    ground: r.frame,
    sheet: r.back,
    card: r.panel,
    over: r.over,
    inset: r.inset,
    "inset-strong": r.inset2,
    border: line(0.18),
    "border-strong": line(0.34),
    line: line(0.13),
    text: r.fg,
    "text-muted": r.fgMuted,
    "text-subtle": r.fgSubtle,
    "text-disabled": r.fgDisabled,
    accent: r.accent,
    "accent-hover": r.accentHover,
    "accent-text": r.accentText,
    "accent-soft": tint(dark ? 0.14 : 0.12),
    highlight: over(0.34),
    "highlight-soft": over(dark ? 0.08 : 0.06),
    ring: over(dark ? 0.52 : 0.5),
    selection: tint(dark ? 0.32 : 0.24),
    scroll: line(0.3),
    "scroll-hover": line(0.5),
  };
};

/** A theme as a style sheet over `styles/tokens.css`, for light and dark at once. */
export function sheetOf(colours: Colours): string {
  return (["light", "dark"] as const)
    .map((mode) => {
      const r = roles(colours, mode);
      if (!r) return "";
      const all = Object.entries(NAMES(r, mode === "dark")).map(([k, v]) => `--${k}:${v}`);
      return `html[data-theme="${mode}"]{${all.join(";")}}`;
    })
    .join("");
}

/** Another one for every other look. */
export const lookKey = (c: Colours) => (c.name === "own" && c.own ? `own ${[c.own.accent, ...Object.values(c.own.light), ...Object.values(c.own.dark)].join(" ")}` : c.name);

/** Lays it on the page. */
export function wear(colours: Colours) {
  const css = sheetOf(colours);
  let at = document.getElementById("look");
  if (!at) {
    if (!css) return;
    at = document.createElement("style");
    at.id = "look";
    document.head.append(at);
  }
  if (at.textContent === css) return;
  at.textContent = css;
  // For what reads the colours itself: the terminal, a new tab.
  document.documentElement.dataset.look = lookKey(colours);
}
