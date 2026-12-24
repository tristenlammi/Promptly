import { useCallback, useMemo } from "react";
import { create } from "zustand";
import type { Item } from "@/protocol";

/**
 * What is expanded. Defaults are chosen so a finished turn reads as a short summary; the
 * person's own clicks are remembered for the session (by item, group or file) and win over
 * the default from then on. Not saved to disk.
 */
interface CollapseStore {
  open: Record<string, boolean>;
}

const useCollapseStore = create<CollapseStore>(() => ({ open: {} }));

/**
 * Whether an item starts expanded. Running commands and sub-agents are open so their work can
 * be watched; anything that failed is open so the reason shows; the rest is one line.
 */
export function defaultExpanded(item: Pick<Item, "status" | "kind">, opts: { superseded?: boolean } = {}): boolean {
  const k = item.kind;
  switch (k.type) {
    case "command":
      return item.status === "in_progress" || item.status === "failed" || (k.exit_code !== null && k.exit_code !== 0);
    case "tool":
      return item.status === "failed";
    case "todos":
      return !opts.superseded;
    default:
      return false;
  }
}

/** Files of a change start closed: the per-file line already says what changed. */
export const FILE_DIFF_DEFAULT = false;
/** An "Explored N files" group starts closed. */
export const EXPLORE_DEFAULT = false;
/** The steps of a turn start folded behind their line. */
export const WORK_DEFAULT = false;

export function fileKey(itemId: string, path: string): string {
  return `${itemId}|${path}`;
}

/** Expanded or not, and a toggle. `fallback` is used until the person has toggled it. */
export function useExpanded(key: string, fallback: boolean): [boolean, () => void] {
  const stored = useCollapseStore((s) => s.open[key]);
  const open = stored ?? fallback;
  const toggle = useCallback(() => {
    useCollapseStore.setState((s) => ({ open: { ...s.open, [key]: !(s.open[key] ?? fallback) } }));
  }, [key, fallback]);
  return [open, toggle];
}

/** Opens or closes many at once (expand all / collapse all). */
export function setExpanded(keys: Iterable<string>, value: boolean): void {
  useCollapseStore.setState((s) => {
    const open = { ...s.open };
    for (const k of keys) open[k] = value;
    return { open };
  });
}

/** Which of these keys are open, as one string: only a change among them renders again. */
export function useOpenOf(keys: readonly string[]): ReadonlySet<string> {
  const open = useCollapseStore((s) => keys.filter((k) => s.open[k] ?? WORK_DEFAULT).join("\n"));
  return useMemo(() => new Set(open ? open.split("\n") : []), [open]);
}

export function getExpanded(key: string): boolean | undefined {
  return useCollapseStore.getState().open[key];
}

/** Forgets every choice (tests). */
export function resetCollapse(): void {
  useCollapseStore.setState({ open: {} });
}
