import { updateUiSettings, useSettingsStore } from "@/stores/settings";

/** How many threads' addresses are remembered (`Settings.ui.preview.recent`, newest first). */
export const MAX_REMEMBERED = 50;

export interface Remembered {
  thread: string;
  url: string;
}

function readAll(ui: unknown): Remembered[] {
  const r = (ui as { preview?: { recent?: unknown } } | null | undefined)?.preview?.recent;
  if (!Array.isArray(r)) return [];
  return r.filter(
    (x): x is Remembered =>
      typeof x === "object" && x !== null && typeof (x as Remembered).thread === "string" && typeof (x as Remembered).url === "string",
  );
}

/** The address last used in a thread, if any. */
export function rememberedFor(ui: unknown, threadId: string): string | null {
  return readAll(ui).find((x) => x.thread === threadId)?.url ?? null;
}

export function useRememberedUrl(threadId: string | null): string | null {
  return useSettingsStore((s) => (threadId ? rememberedFor(s.settings?.ui, threadId) : null));
}

/** Remembers the address for the thread; the oldest thread beyond the limit is forgotten. */
export function rememberUrl(threadId: string, url: string): void {
  const all = readAll(useSettingsStore.getState().settings?.ui);
  if (all[0]?.thread === threadId && all[0].url === url) return;
  const next = [{ thread: threadId, url }, ...all.filter((x) => x.thread !== threadId)].slice(0, MAX_REMEMBERED);
  updateUiSettings({ preview: { recent: next } });
}
