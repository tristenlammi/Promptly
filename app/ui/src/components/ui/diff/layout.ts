import { useSettingsStore } from "@/stores/settings";

/** How a diff is laid out: one column, or the old side beside the new. */
export type DiffLayout = "unified" | "split";

/** Reads `Settings.ui.appearance.diffMode`, what "Show changes as" in Settings → Appearance writes. */
export function diffLayoutFrom(ui: unknown): DiffLayout {
  const a = typeof ui === "object" && ui !== null ? (ui as Record<string, unknown>).appearance : null;
  const v = typeof a === "object" && a !== null ? (a as Record<string, unknown>).diffMode : null;
  return v === "split" ? "split" : "unified";
}

/** The person's default diff layout (Settings → Appearance). A view they toggled themselves wins. */
export function useDiffLayoutPreference(): DiffLayout {
  return useSettingsStore((s) => diffLayoutFrom(s.settings?.ui));
}
