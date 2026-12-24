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

/** Whose subscription an agent uses, and the colour it goes by. Agents not here have no ring. */
const MAKERS: readonly { provider: string; name: string; color: string }[] = [
  { provider: "claude", name: "Claude", color: "var(--accent)" },
  // White on dark; on light, where white cannot be seen, the ink of the text.
  { provider: "codex", name: "OpenAI", color: "var(--fg)" },
  { provider: "antigravity", name: "Gemini", color: "var(--success)" },
  { provider: "deepseek", name: "DeepSeek", color: "var(--info)" },
];

export interface UsageRing {
  id: string;
  name: string;
  used: number;
  color: string;
}

/**
 * One figure for each maker whose agent is here and says how much is used: the fullest window
 * that counts every model. When every limit is of some kind of model (Antigravity's "Gemini"
 * and "Claude and GPT"), its own kind, which comes first. The rest is in the popover.
 */
export function usageRings(providers: readonly ProviderInfo[], limits: Readonly<Record<string, RateLimits | undefined>>): UsageRing[] {
  return MAKERS.flatMap(({ provider, name, color }) => {
    const said = limits[provider];
    if (!said || !providers.some((p) => p.id === provider && p.installed)) return [];
    const shared = said.windows.filter((w) => !w.group);
    const own = shared.length ? shared : said.windows.filter((w) => w.group === said.windows[0]?.group);
    const used = maxUsed({ ...said, windows: own });
    return used == null ? [] : [{ id: provider, name, used, color }];
  });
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
