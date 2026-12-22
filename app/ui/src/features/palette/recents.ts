import { useMemo } from "react";
import { updateUiSettings, useSettingsStore, useUiSetting } from "@/stores/settings";

/** How many recently used commands are remembered (in `Settings.ui.palette.recent`). */
export const MAX_RECENT = 20;

let session: string[] = [];
const EMPTY: string[] = [];

function dedupe(ids: string[]): string[] {
  return [...new Set(ids)].slice(0, MAX_RECENT);
}

function persisted(): string[] {
  const ui = useSettingsStore.getState().settings?.ui as { palette?: { recent?: unknown } } | undefined;
  const r = ui?.palette?.recent;
  return Array.isArray(r) ? r.filter((x): x is string => typeof x === "string") : EMPTY;
}

/** Notes that a command was just used: first in the list, kept for the session and saved. */
export function recordRecent(commandId: string): void {
  session = dedupe([commandId, ...session, ...persisted()]);
  updateUiSettings({ palette: { recent: session } });
}

/** Recently used command ids, newest first. */
export function useRecentCommandIds(): string[] {
  const saved = useUiSetting<string[]>("palette.recent", EMPTY);
  return useMemo(() => dedupe([...session, ...(Array.isArray(saved) ? saved : EMPTY)]), [saved]);
}

/** For tests: forget this session's list. */
export function resetRecentsForTests(): void {
  session = [];
}
