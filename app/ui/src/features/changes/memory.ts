import { create } from "zustand";
import { showRightTab } from "@/app/layout";
import { useDiffLayoutPreference } from "@/components/ui";
import { registerCommand } from "@/lib/commands";
import type { FileDiff } from "@/protocol";
import { updateUiSettings, useUiSetting } from "@/stores";
import type { Scope } from "./scope";

/*
 * What the Changes panel remembers. Session memory (lost on reload): the scope per thread, the
 * files marked viewed, a turn asked for from elsewhere. Settings (`Settings.ui.changes`): how
 * the diff and the list are drawn.
 */

// ---- Preferences, in Settings.ui.changes -------------------------------------------------

export type DiffMode = "unified" | "split";
export type ListMode = "flat" | "tree";

/** The panel's own toggle when the person used it, else the default layout from Appearance. */
export function useDiffMode(): DiffMode {
  const own = useUiSetting<string | null>("changes.diffMode", null);
  const pref = useDiffLayoutPreference();
  return own === "split" || own === "unified" ? own : pref;
}
export function useListMode(): ListMode {
  const v = useUiSetting<string>("changes.listMode", "tree");
  return v === "flat" ? "flat" : "tree";
}
export function useWrap(): boolean {
  return useUiSetting<boolean>("changes.wrap", false) === true;
}
export function setChangesPref(patch: { diffMode?: DiffMode; listMode?: ListMode; wrap?: boolean }): void {
  updateUiSettings({ changes: patch });
}

// ---- Scope per thread ---------------------------------------------------------------------

export const useScopeStore = create<{ byThread: Record<string, Scope> }>(() => ({ byThread: {} }));
const THREAD_SCOPE: Scope = { kind: "thread" };

export function useScope(threadId: string): Scope {
  return useScopeStore((s) => s.byThread[threadId] ?? THREAD_SCOPE);
}
export function setScope(threadId: string, scope: Scope): void {
  useScopeStore.setState((s) => ({ byThread: { ...s.byThread, [threadId]: scope } }));
}

// ---- Viewed ticks -------------------------------------------------------------------------

/** At most this many viewed marks are kept; the oldest go first. */
const MAX_VIEWED = 5000;

export const useViewedStore = create<{ marks: Map<string, string> }>(() => ({ marks: new Map() }));

/** What a file looked like when it was marked viewed: a different change clears the mark. */
export function fileSignature(f: FileDiff): string {
  return `${f.change}:${f.old_path ?? ""}:${f.added}:${f.removed}`;
}

export function viewedKey(threadId: string, scopeKey: string, path: string): string {
  return `${threadId}\u0000${scopeKey}\u0000${path}`;
}

export function isViewed(marks: Map<string, string>, key: string, f: FileDiff): boolean {
  return marks.get(key) === fileSignature(f);
}

export function setViewed(key: string, f: FileDiff, viewed: boolean): void {
  useViewedStore.setState((s) => {
    const marks = new Map(s.marks);
    marks.delete(key);
    if (viewed) marks.set(key, fileSignature(f));
    while (marks.size > MAX_VIEWED) {
      const first = marks.keys().next().value;
      if (first === undefined) break;
      marks.delete(first);
    }
    return { marks };
  });
}

// ---- "Show the changes of turn X", from elsewhere in the app --------------------------------

export interface TurnRequest {
  threadId: string;
  turnId: string;
}

/** Takes a request: remembers the scope for that thread and shows the panel. */
export function requestTurnChanges(req: TurnRequest): void {
  setScope(req.threadId, { kind: "turn", turnId: req.turnId });
  showRightTab("changes", { toggle: false });
}

let registered = false;
/** Registers `changes.showTurn` (once, for the app's life; the panel itself may not be mounted). */
export function registerChangesCommands(): void {
  if (registered) return;
  registered = true;
  registerCommand({
    id: "changes.showTurn",
    title: "Show the changes of a turn",
    group: "View",
    // Only ever run with a turn to show; the palette lists "Show changes" for the panel.
    unlisted: true,
    run: (args) => {
      if (args) requestTurnChanges(args);
    },
  });
}