import type { ProviderInfo, RateLimits, RateWindow } from "@/protocol";

/** Work is held back from an agent used this far, when the project does not say. */
export const DEFAULT_HOLD_PERCENT = 80;

/** The fullest window an agent reported, as a percentage. Null when it gave no figure. */
export function maxUsed(limits: RateLimits | undefined): number | null {
  let max: number | null = null;
  for (const w of limits?.windows ?? []) {
    if (w.used_percent != null && (max == null || w.used_percent > max)) max = w.used_percent;
  }
  return max;
}

/** True when a window is used as far as the point where work is held back. */
export function atHold(w: RateWindow, holdPercent: number): boolean {
  if (w.used_percent != null) return w.used_percent >= holdPercent;
  return w.status === "warning" || w.status === "rejected";
}

/** "Claude Code" → "Claude": an agent's name, short enough for the top bar. */
export function shortName(p: ProviderInfo): string {
  return p.name.split(/\s+/)[0] || p.name;
}

/** "5 hours" → "5 hours", "week" → "Week": a window's label as a row's text. */
export function windowLabel(label: string): string {
  return label ? label[0]!.toUpperCase() + label.slice(1) : label;
}
