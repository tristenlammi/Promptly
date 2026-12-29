import { useEffect, useMemo } from "react";
import { useWebStore } from "@/features/browser/store";
import { usePromptlyStore } from "@/features/promptly/store";
import { isAway } from "@/lib/away";
import { updateUiSettings, useSettingsStore, useUiSetting } from "@/stores/settings";
import type { Project } from "@/protocol";
import type { Organising } from "@/stores/organising";

/** What the dock remembers, in `Settings.ui.dock`. */
interface Saved {
  /** Names under the icons. Not chosen here: as on the Promptly side, else shown. */
  names?: boolean | null;
  /** In view while working too, instead of stepping aside. */
  stay?: boolean | null;
  /** When it was first used, how often since, and whether hiding the names was offered. */
  since?: number | null;
  uses?: number | null;
  offered?: boolean | null;
}

const NONE: Saved = {};
/** Names are offered to be hidden after this many uses, and this long after the first. */
const OFFER_USES = 30;
const OFFER_MS = 3 * 24 * 60 * 60 * 1000;

export function useDockPrefs(): { names: boolean; stay: boolean; offer: boolean } {
  const saved = useUiSetting<Saved>("dock", NONE);
  const there = usePromptlyStore((s) => s.state?.look?.names);
  const names = saved.names ?? (typeof there === "boolean" ? there : true);
  const offer = names && !saved.offered && saved.names == null && (saved.uses ?? 0) >= OFFER_USES && Date.now() - (saved.since ?? Date.now()) > OFFER_MS;
  return { names, stay: saved.stay === true, offer };
}

export const setDock = (patch: Saved): void => updateUiSettings({ dock: patch });

/** Counts a use, until there are enough to offer hiding the names. */
export function dockUsed(): void {
  const ui = useSettingsStore.getState().settings?.ui as { dock?: Saved } | undefined;
  const { uses, since, offered } = ui?.dock ?? NONE;
  if (offered || (uses ?? 0) > OFFER_USES) return;
  setDock({ uses: (uses ?? 0) + 1, ...(since ? {} : { since: Date.now() }) });
}

/** How much the dock keeps free under a page, in pixels. */
export const dockRoom = (names: boolean): number => (names ? 108 : 92);

/** Projects with the dock around it: in the desktop app, and in a browser at the computer. On
 *  another device the page around this one has the ways to get about. */
export const hasDock = (): boolean => !isAway();

/** Is Projects what the window shows? The other sides lie over it, with Projects still there. */
export function useProjectsShowing(): boolean {
  const browser = useWebStore((s) => !!s.state?.showing);
  const promptly = usePromptlyStore((s) => !!s.state?.showing);
  return !browser && !promptly;
}

/** Keeps `--dock-room` on the page while Projects is what the window shows: a page ends where the
 *  bar begins, and so do the notes at the edge of the window. */
export function useDockRoom(px: number): void {
  const showing = useProjectsShowing();
  useEffect(() => {
    if (!showing) return;
    const root = document.documentElement;
    root.style.setProperty("--dock-room", `${px}px`);
    return () => void root.style.removeProperty("--dock-room");
  }, [px, showing]);
}

/**
 * The projects with a place in the dock: the pinned ones, then those used last, in an order that
 * does not change with every visit. The open one is there too, at the end if it has no place.
 */
export function dockProjects(projects: readonly Project[], { pinned, archived }: Organising, open: string | null, room: number): Project[] {
  const listed = projects.filter((p) => !(p.id in archived));
  const pins = listed.filter((p) => p.id in pinned).sort((a, b) => pinned[a.id]! - pinned[b.id]!);
  const lately = listed
    .filter((p) => !(p.id in pinned))
    .sort((a, b) => b.last_opened_at - a.last_opened_at)
    .slice(0, Math.max(0, room - pins.length))
    .sort((a, b) => a.created_at - b.created_at);
  const shown = [...pins, ...lately].slice(0, Math.max(0, room));
  const here = open && !shown.some((p) => p.id === open) ? projects.find((p) => p.id === open) : undefined;
  return here ? [...shown.slice(0, Math.max(0, room - 1)), here] : shown;
}

export function useDockProjects(projects: readonly Project[], organising: Organising, open: string | null, room: number): Project[] {
  return useMemo(() => dockProjects(projects, organising, open, room), [projects, organising, open, room]);
}
