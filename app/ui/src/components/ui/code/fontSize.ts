import type { CSSProperties } from "react";
import { useSettingsStore } from "@/stores/settings";

/** The code font size when the person has not chosen one (Settings → Appearance). */
export const DEFAULT_CODE_FONT_SIZE = 13;

/** Reads `Settings.ui.appearance.codeFontSize`, the size the Appearance settings write. */
export function codeFontSizeFrom(ui: unknown): number {
  const a = typeof ui === "object" && ui !== null ? (ui as Record<string, unknown>).appearance : null;
  const v = typeof a === "object" && a !== null ? (a as Record<string, unknown>).codeFontSize : null;
  return typeof v === "number" && Number.isFinite(v) ? Math.min(24, Math.max(9, Math.round(v))) : DEFAULT_CODE_FONT_SIZE;
}

/** The code font size in pixels, for code blocks, file views and diffs. Follows the setting live. */
export function useCodeFontSize(): number {
  return useSettingsStore((s) => codeFontSizeFrom(s.settings?.ui));
}

/** The height of one line of code at a size, in pixels (what diff rows are drawn at). */
export function codeLineHeight(size: number): number {
  return Math.round(size * 1.55);
}

/**
 * CSS variables for code inside an element: `--pp-code-size` and `--pp-code-line`. Diff rows
 * read them (with 12 px / 20 px when they are not set).
 */
export function codeSizeVars(size: number): CSSProperties {
  return { "--pp-code-size": `${size}px`, "--pp-code-line": `${codeLineHeight(size)}px` } as CSSProperties;
}
