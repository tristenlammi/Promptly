import { create } from "zustand";

interface PaletteState {
  open: boolean;
  /** What the box holds when it opens ("" or a mode prefix). */
  initial: string;
  /** Bumped on every open, so the box resets even when it was already open. */
  nonce: number;
  /** What it rises from: the dock's box, or the bottom of the window. */
  from: "pill" | "dock";
}

export const usePaletteState = create<PaletteState>(() => ({ open: false, initial: "", nonce: 0, from: "dock" }));

let returnTo: HTMLElement | null = null;

/** Where focus goes back to when the palette closes. */
export function focusReturnTarget(): HTMLElement | null {
  return returnTo;
}

export function openPalette(initial = "", from: PaletteState["from"] = "dock"): void {
  const a = document.activeElement;
  // Opened from inside the palette itself (a command that reopens it): keep the first target.
  if (a instanceof HTMLElement && !a.closest("[data-command-palette]")) returnTo = a;
  usePaletteState.setState((s) => ({ open: true, initial, from, nonce: s.nonce + 1 }));
}

export function closePalette(): void {
  usePaletteState.setState({ open: false });
}

export function togglePalette(): void {
  if (usePaletteState.getState().open) closePalette();
  else openPalette();
}
