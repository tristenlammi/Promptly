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
  /** Threads whose preview an agent uses while they are not on screen: kept out of sight. */
  behind: string[];
  /** An address someone asked a thread's preview to show; the panel takes it once. */
  open: { threadId: string; url: string } | null;
}>(() => ({
  focusNonce: 0,
  reloadNonce: 0,
  pickNonce: 0,
  agent: [],
  behind: [],
  open: null,
}));

/**
 * Asks a thread's preview to show an address. The panel may not be mounted yet (its tab is
 * closed): the request waits for it, so show the tab too.
 */
export function requestOpen(threadId: string, url: string): void {
  usePreviewBus.setState({ open: { threadId, url } });
}

/** How many previews are kept out of sight at once, and for how long after their last use. */
const MOST_BEHIND = 2;
const BEHIND_FOR_MS = 3 * 60_000;
const leave = new Map<string, ReturnType<typeof setTimeout>>();

/** Keeps a thread's preview going out of sight, for the agent that uses it. */
export function keepBehind(threadId: string): void {
  usePreviewBus.setState((s) => ({ behind: [...s.behind.filter((t) => t !== threadId), threadId].slice(-MOST_BEHIND) }));
  clearTimeout(leave.get(threadId));
  leave.set(
    threadId,
    setTimeout(() => {
      leave.delete(threadId);
      usePreviewBus.setState((s) => ({ behind: s.behind.filter((t) => t !== threadId) }));
    }, BEHIND_FOR_MS),
  );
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
