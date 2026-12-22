import { create } from "zustand";
import type { PreviewCommandEvent } from "@/protocol";

/**
 * How the commands reach the panel, which is mounted only while its tab shows. A command bumps
 * a counter; the panel acts when the counter is ahead of what it has handled.
 */
export const usePreviewBus = create<{
  focusNonce: number;
  reloadNonce: number;
  pickNonce: number;
  /** What agents asked for in a thread's preview, for that thread's panel to do. */
  agent: PreviewCommandEvent[];
  /** An address someone asked a thread's preview to show; the panel takes it once. */
  open: { threadId: string; url: string } | null;
}>(() => ({
  focusNonce: 0,
  reloadNonce: 0,
  pickNonce: 0,
  agent: [],
  open: null,
}));

/**
 * Asks a thread's preview to show an address. The panel may not be mounted yet (its tab is
 * closed): the request waits for it, so show the tab too.
 */
export function requestOpen(threadId: string, url: string): void {
  usePreviewBus.setState({ open: { threadId, url } });
}

/** Starts (or stops) picking an element in the page being shown. */
export function requestPick(): void {
  usePreviewBus.setState((s) => ({ pickNonce: s.pickNonce + 1 }));
}

export function requestAddressFocus(): void {
  usePreviewBus.setState((s) => ({ focusNonce: s.focusNonce + 1 }));
}

export function requestReload(): void {
  usePreviewBus.setState((s) => ({ reloadNonce: s.reloadNonce + 1 }));
}
