import { useEffect, useState } from "react";
import { create } from "zustand";
import { isAway, isBare } from "@/lib/away";
import { tell } from "@/lib/engine/frame";
import { updateUiSettings, useSettingsStore } from "@/stores/settings";

/** The tabs of the right panel. `side` is the one labelled "Ask". */
export type RightTab = "changes" | "files" | "git" | "preview" | "side" | "team" | "issues" | "jobs" | "overview";
export const RIGHT_TABS: RightTab[] = ["changes", "files", "git", "preview", "side", "team", "issues", "jobs", "overview"];

/** What the frame remembers in `Settings.ui.layout`. Sizes in pixels. */
export interface LayoutPrefs {
  sidebarOpen: boolean;
  rightOpen: boolean;
  terminalOpen: boolean;
  sidebarWidth: number;
  rightWidth: number;
  terminalHeight: number;
  rightTab: RightTab;
}

/** Below this width there is one thing on the screen at a time: a phone. */
export const PHONE_WIDTH = 720;

export const DEFAULT_LAYOUT: LayoutPrefs = {
  sidebarOpen: true,
  rightOpen: false,
  terminalOpen: false,
  sidebarWidth: 280,
  rightWidth: 440,
  terminalHeight: 240,
  rightTab: "changes",
};

function read(ui: unknown): LayoutPrefs {
  const l = (typeof ui === "object" && ui !== null ? (ui as Record<string, unknown>).layout : null) as
    | Partial<LayoutPrefs>
    | null
    | undefined;
  if (!l || typeof l !== "object") return DEFAULT_LAYOUT;
  const out = { ...DEFAULT_LAYOUT };
  for (const k of Object.keys(DEFAULT_LAYOUT) as (keyof LayoutPrefs)[]) {
    const v = l[k];
    if (v !== undefined && v !== null && typeof v === typeof DEFAULT_LAYOUT[k]) (out as Record<string, unknown>)[k] = v;
  }
  if (!RIGHT_TABS.includes(out.rightTab)) out.rightTab = "changes";
  return out;
}

/** On another device: its own, for as long as it is open. The computer's window keeps its own. */
const useAwayLayout = create<LayoutPrefs>(() => ({ ...DEFAULT_LAYOUT, sidebarOpen: window.innerWidth >= PHONE_WIDTH }));

let lastUi: unknown = undefined;
let lastLayout: LayoutPrefs = DEFAULT_LAYOUT;

/** The layout preferences (defaults until the settings have loaded). */
export function useLayout(): LayoutPrefs {
  const there = useAwayLayout();
  const here = useSettingsStore((s) => {
    const ui = s.settings?.ui;
    if (ui !== lastUi) {
      lastUi = ui;
      lastLayout = read(ui);
    }
    return lastLayout;
  });
  return isAway() ? there : here;
}

export function getLayout(): LayoutPrefs {
  return isAway() ? useAwayLayout.getState() : read(useSettingsStore.getState().settings?.ui);
}

export function setLayout(patch: Partial<LayoutPrefs>): void {
  if (isAway()) useAwayLayout.setState(patch);
  else updateUiSettings({ layout: patch });
}

export function toggleSidebar(): void {
  // The list is the page's around this one.
  if (isBare()) return tell({ pp: "sidebar" });
  setLayout({ sidebarOpen: !getLayout().sidebarOpen });
}
export function toggleRightPanel(): void {
  setLayout({ rightOpen: !getLayout().rightOpen });
}
export function toggleTerminal(): void {
  setLayout({ terminalOpen: !getLayout().terminalOpen });
}
/** Opens the right panel on a tab (or closes it if that tab is already showing). */
export function showRightTab(tab: RightTab, { toggle = true }: { toggle?: boolean } = {}): void {
  const l = getLayout();
  if (toggle && l.rightOpen && l.rightTab === tab) setLayout({ rightOpen: false });
  else setLayout({ rightOpen: true, rightTab: tab });
}

/** The window's width, or its height, updated on resize. */
function useWindowSize(which: "innerWidth" | "innerHeight"): number {
  const [n, setN] = useState(() => window[which]);
  useEffect(() => {
    const on = () => setN(window[which]);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, [which]);
  return n;
}
export const useWindowWidth = (): number => useWindowSize("innerWidth");
export const useWindowHeight = (): number => useWindowSize("innerHeight");

/** Below this width the right panel floats over the thread instead of taking room beside it. */
export const NARROW_WIDTH = 1000;
