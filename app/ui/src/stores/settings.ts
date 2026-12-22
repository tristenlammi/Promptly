import { create } from "zustand";
import { toast } from "@/components/ui/Toast";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { mergePatch, mergePatches, type JsonValue } from "@/lib/mergePatch";
import type { Settings } from "@/protocol";
import type { LoadStatus } from "./types";

export interface SettingsStore {
  settings: Settings | null;
  status: LoadStatus;
  error: string | null;
}

export const useSettingsStore = create<SettingsStore>(() => ({ settings: null, status: "idle", error: null }));

export async function loadSettings(): Promise<void> {
  if (useSettingsStore.getState().status === "idle") useSettingsStore.setState({ status: "loading" });
  try {
    const settings = await call("settings.get", {});
    useSettingsStore.setState({ settings, status: "ready", error: null });
  } catch (e) {
    useSettingsStore.setState({ status: "error", error: errorMessage(e) });
  }
}

/**
 * Changes settings with a JSON merge patch (`{ theme: "dark" }`, `{ default_model: null }`).
 * Applied here at once; the engine's answer replaces it; on failure it is put back and a toast
 * says why.
 */
export async function updateSettings(patch: Record<string, unknown>): Promise<void> {
  const before = useSettingsStore.getState().settings;
  if (before) useSettingsStore.setState({ settings: mergePatch(before, patch) });
  try {
    const settings = await call("settings.update", { patch: patch as JsonValue });
    useSettingsStore.setState({ settings: withUnsentUi(settings) });
  } catch (e) {
    if (before) useSettingsStore.setState({ settings: before });
    toast.error("Couldn't save the setting", { description: errorMessage(e) });
  }
}

let uiPatch: Record<string, unknown> = {};

/** The engine's settings, with what {@link updateUiSettings} has still to send kept on top. */
export function withUnsentUi(settings: Settings): Settings {
  return { ...settings, ui: mergePatch(settings.ui, uiPatch) };
}

let uiTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Remembers something in `Settings.ui` (panel sizes, the open tab). Applied here at once and
 * sent to the engine at most every 400 ms. Keys are namespaced by who owns them
 * (`{ layout: {...} }`, `{ timeline: {...} }`).
 */
export function updateUiSettings(patch: Record<string, unknown>): void {
  const s = useSettingsStore.getState().settings;
  if (s) useSettingsStore.setState({ settings: { ...s, ui: mergePatch(s.ui, patch) } });
  // What waits to be sent is itself a patch: a removal in it must stay a removal.
  uiPatch = mergePatches(uiPatch, patch) as Record<string, unknown>;
  if (uiTimer) clearTimeout(uiTimer);
  uiTimer = setTimeout(() => {
    const p = uiPatch;
    uiPatch = {};
    uiTimer = null;
    call("settings.update", { patch: { ui: p as JsonValue } }).catch(() => {
      // Remembering a panel size is not worth an error message.
    });
  }, 400);
}

/** Forgets what {@link updateUiSettings} has still to send (between tests). */
export function dropUnsentUi(): void {
  if (uiTimer) clearTimeout(uiTimer);
  uiTimer = null;
  uiPatch = {};
}

/** The settings (null until loaded). */
export const useSettings = () => useSettingsStore((s) => s.settings);

/** One value from `Settings.ui` by path ("layout.sidebarWidth"), with a fallback. */
export function useUiSetting<T>(path: string, fallback: T): T {
  return useSettingsStore((s) => {
    let v: unknown = s.settings?.ui;
    for (const k of path.split(".")) {
      if (typeof v !== "object" || v === null) return fallback;
      v = (v as Record<string, unknown>)[k];
    }
    return v === undefined || v === null ? fallback : (v as T);
  });
}

/** Builds a nested patch from a dotted path: ("layout.sidebar", 240) → { layout: { sidebar: 240 } }. */
export function uiPatchAt(path: string, value: unknown): Record<string, unknown> {
  return path
    .split(".")
    .reverse()
    .reduce<unknown>((acc, k) => ({ [k]: acc }), value) as Record<string, unknown>;
}
