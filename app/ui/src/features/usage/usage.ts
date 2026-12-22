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

/** What a model is called: its id and name, and for an agent's own default the model it says that is. */
function modelWords(p: ProviderInfo | undefined, model: string | null | undefined): string {
  const id = model ?? "default";
  const m = p?.models.find((x) => x.id === id) ?? (id === "default" ? p?.models.find((x) => x.is_default) : undefined);
  if (!m) return id;
  return `${m.id} ${m.name} ${m.id === "default" ? (m.description?.split("·")[0] ?? "") : ""}`;
}

/** The windows work on a model counts against ("week (Fable)" only counts Fable); all of them when none is known to fit it. */
export function windowsFor(limits: RateLimits | undefined, provider: ProviderInfo | undefined, model: string | null | undefined): RateWindow[] {
  const all = limits?.windows ?? [];
  const words = modelWords(provider, model).toLowerCase();
  const fit = all.filter((w) => !w.models?.length || w.models.some((m) => words.includes(m.toLowerCase())));
  return fit.length ? fit : all;
}

/**
 * An agent's use in as few figures as say it: the fullest window that counts every model, and
 * beside it one for each kind of model with a limit of its own ("Claude 27%", "Fable 43%").
 */
export function usageParts(p: ProviderInfo, limits: RateLimits | undefined): { id: string; name: string; used: number }[] {
  if (!limits) return [];
  const max = (windows: RateWindow[]) => maxUsed({ ...limits, windows });
  const shared = max(limits.windows.filter((w) => !w.group));
  if (shared == null) {
    // Every limit is of some kind of model (Antigravity's "Gemini" and "Claude and GPT"): the
    // fullest, called by the agent's own kind, which comes first, or else by the agent.
    const used = maxUsed(limits);
    if (used == null) return [];
    const own = limits.windows[0]?.group;
    const name = own && limits.windows.some((w) => w.group === own && w.used_percent === used) ? own : shortName(p);
    return [{ id: p.id, name, used }];
  }
  const groups = [...new Set(limits.windows.flatMap((w) => (w.group ? [w.group] : [])))];
  return [
    { id: p.id, name: shortName(p), used: shared },
    ...groups.flatMap((g) => {
      const used = max(limits.windows.filter((w) => w.group === g));
      return used == null ? [] : [{ id: `${p.id}:${g}`, name: g, used }];
    }),
  ];
}

const LONG: Record<string, string> = { "5 hours": "5-hour", week: "weekly" };

/** A window's label before the word "limit": "5-hour", "weekly", "weekly Fable". */
export function limitName(label: string): string {
  const [, long = label, group] = /^(.*?)(?: \((.+)\))?$/.exec(label) ?? [];
  return [LONG[long] ?? long, group].filter(Boolean).join(" ");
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
