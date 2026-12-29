import { createContext, useContext, useEffect, useLayoutEffect } from "react";
import { useLocation } from "react-router-dom";
import { create } from "zustand";

import type { NavApp } from "@/items/builtInApps";

import { rootOf } from "./grow";

/**
 * The frame around every page: the board, the page lying on it, and the dock.
 *
 * What is at the bottom of the screen:
 * - ``dock``   the dock (a phone: the bar) is there, and the page ends above it.
 * - ``aside``  the page needs all of it (a document, a whiteboard, a map): the
 *              dock is off the screen, and a small grey handle brings it back.
 * - ``own``    a phone page with a box to write in at the bottom: that box is
 *              in the bar's place.
 */
export type DockMode = "dock" | "aside" | "own";

/** What hangs above the dock. */
export type DockPanel = "apps" | "live" | null;

/** What can be opened from anywhere in the frame. */
export type FrameDialog = "inbox" | "invites" | "feedback" | "newfolder" | null;

interface FrameState {
  asides: number;
  owns: number;
  asks: number;
  /** Aside, but called back with the handle. */
  peek: boolean;
  panel: DockPanel;
  dialog: FrameDialog;
  /** The page at ``path`` is this app, whatever its address says. */
  page: { path: string; app: string } | null;
  open: (panel: DockPanel) => void;
  show: (dialog: FrameDialog) => void;
  setPeek: (peek: boolean) => void;
}

export const useFrame = create<FrameState>((set) => ({
  asides: 0,
  owns: 0,
  asks: 0,
  peek: false,
  panel: null,
  dialog: null,
  page: null,
  open: (panel) => set({ panel }),
  show: (dialog) => set({ dialog }),
  setPeek: (peek) => set({ peek }),
}));

/** True inside Promptly's frame. An app in a window of its own has none. */
export const InFrame = createContext(false);
export const useInFrame = () => useContext(InFrame);

/** Whether the top of this page starts with the way back to the board. Off
 *  where a page is drawn beside or inside another one. */
export const BoardLead = createContext(true);

function useCount(key: "asides" | "owns" | "asks", active: boolean) {
  const here = useInFrame();
  useLayoutEffect(() => {
    if (!active || !here) return;
    const add = (n: number) => useFrame.setState((s) => ({ [key]: s[key] + n }) as Pick<FrameState, typeof key>);
    add(1);
    return () => add(-1);
  }, [key, active, here]);
}

/**
 * This page wants the whole screen: a document, a sheet, a whiteboard, a map,
 * a lesson. The dock steps aside until the page is left (or ``active`` is
 * false); the handle at the bottom brings it back.
 */
export function useDockAside(active = true): void {
  useCount("asides", active);
}

/** On a phone, this page has a box to write in at the bottom (a chat, a
 *  room): it takes the bar's place. */
export function useOwnBar(active = true): void {
  useCount("owns", active);
}

/** This page has its own place to ask, so the dock doesn't offer it twice. */
export function useOwnAsk(active = true): void {
  useCount("asks", active);
}

/** An app kept in a file is itself at any address: ``/files/item/…`` (search,
 *  Files, an older link) as much as ``/apps/workout/…``. The page says which. */
export function useIsApp(kind: string): void {
  const here = useInFrame();
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    if (here) useFrame.setState({ page: { path: pathname, app: `/apps/${kind}` } });
  }, [here, pathname, kind]);
}

/** ``pathname`` as the address of the app that is open there. */
export function placeOf(pathname: string, page = useFrame.getState().page): string {
  return page?.path === pathname ? page.app : pathname;
}

const IN_A_FILE = "/files/item/";

/** Which of these apps is open: also from inside it (a chat, a file). An app
 *  the person hasn't added, opened from somebody else's file, is a file. */
export function appAt(pathname: string, page: FrameState["page"], apps: NavApp[], ready = true): NavApp | undefined {
  const place = placeOf(pathname, page);
  const found = apps.find((a) => (a.id === "photos" ? rootOf(place) === "/photos" : a.id === "files" ? rootOf(place) === "/files" && !place.startsWith(IN_A_FILE) : place === a.to || place.startsWith(`${a.to}/`)));
  return found ?? (ready && page?.path === pathname && pathname.startsWith("/files/") ? apps.find((a) => a.id === "files") : undefined);
}

/** How high the dock's room is, without the phone's gesture area. */
export const DOCK_ROOM = { icons: 92, names: 108, phone: 82 } as const;

/** Keeps ``--dock-room`` on <html>: everything below it belongs to the frame.
 *  For what a page fixes to the bottom of the screen:
 *  ``bottom: calc(12px + var(--dock-room, env(safe-area-inset-bottom, 0px)))`` */
export function useDockRoom(px: number): void {
  useEffect(() => {
    const el = document.documentElement;
    el.style.setProperty("--dock-room", px ? `calc(${px}px + env(safe-area-inset-bottom, 0px))` : "env(safe-area-inset-bottom, 0px)");
    return () => {
      el.style.removeProperty("--dock-room");
    };
  }, [px]);
}
