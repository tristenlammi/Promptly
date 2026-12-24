import type { AppKind, Effort, Helper, ModelChoice, ProviderInfo, UsagePolicy, UsagePreset } from "@/protocol";

/** What each named set of limits stands for. "Custom" is whatever was set by hand. */
export const PRESETS: Record<Exclude<UsagePreset, "custom">, Omit<UsagePolicy, "preset" | "plan_limit_percent">> = {
  light: { helpers_at_once: 1, model_choice: "cheapest", slow_at_percent: 60 },
  balanced: { helpers_at_once: 2, model_choice: "cheapest", slow_at_percent: 80 },
  all_out: { helpers_at_once: 6, model_choice: "strongest", slow_at_percent: 95 },
};

export const HELPERS_AT_ONCE = { min: 1, max: 50 } as const;
export const SLOW_AT = { min: 1, max: 100 } as const;

/** Picking a preset sets its numbers; picking "Custom" keeps the numbers as they are. */
export function withPreset(policy: UsagePolicy, preset: UsagePreset): UsagePolicy {
  return preset === "custom" ? { ...policy, preset } : { ...policy, preset, ...PRESETS[preset] };
}

/** The limit for one plan is no part of a preset: 0 stands for none. */
export const PLAN_LIMIT = { min: 0, max: 100 } as const;
export const planLimitText = (percent: number) => (percent < 1 ? "No limit" : `${percent}% of a week`);

/** A number changed by hand: the limits are no longer a named set. */
export function withChange(policy: UsagePolicy, patch: Partial<Omit<UsagePolicy, "preset">>): UsagePolicy {
  return { ...policy, ...patch, preset: "custom" };
}

export const MODEL_CHOICES: { value: ModelChoice; label: string }[] = [
  { value: "cheapest", label: "Cheapest that can do it" },
  { value: "suited", label: "Best suited" },
  { value: "strongest", label: "Strongest" },
];

/** "80% used"; at 100 work is never held back. */
export function slowAtText(percent: number): string {
  return percent >= 100 ? "Never" : `${percent}% used`;
}

export function effortLabel(e: Effort): string {
  return e === "xhigh" ? "Extra high" : e[0]!.toUpperCase() + e.slice(1);
}

/** What kind of app a project can be, how it is tried, and what a start command looks like for it. */
export const APP_KINDS: { value: AppKind; label: string; line: string; example: string }[] = [
  { value: "web", label: "Website or web app", line: "Opens in the preview beside the chat.", example: "npm run dev -- --port {port}" },
  { value: "desktop", label: "Desktop app", line: "Opens in a window of its own.", example: "npm run tauri dev" },
  { value: "phone", label: "Phone app", line: "Shown in the preview where it can run in a browser, and otherwise in an emulator.", example: "npx expo start --web --port {port}" },
  { value: "game", label: "Game", line: "Opens in a window of its own, or in the preview when it runs in a browser.", example: "godot --path ." },
  { value: "cli", label: "Command-line tool", line: "Runs in the terminal here.", example: "go run ./cmd/tool --help" },
  { value: "library", label: "Library, or nothing to start", line: "There is nothing to open. It is tried by its tests.", example: "" },
];

export const DEFAULT_DESCRIPTION = "General coding work";

/** What a helper may be called: lower-case letters, digits and dashes, ending in neither dash. */
export const helperNameOk = (name: string) => /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/.test(name);

/**
 * A helper's name from its model: "claude-sonnet-4-5" → "claude-sonnet", "openai/gpt-5-codex" →
 * "gpt-5-codex". Without a model, the agent's id. A number is added when the name is taken.
 */
export function helperName(model: string | null | undefined, providerId: string, taken: Iterable<string>): string {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const last = (model ?? "").split("/").pop() ?? "";
  // Trailing version numbers and dates say nothing a person would call it by.
  let base = slug(last).replace(/(-\d+)+$/, "");
  if (!base) base = slug(last) || slug(providerId) || "helper";
  base = base.slice(0, 32).replace(/-+$/, "");
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** A line of the team table: one model of one agent, on the team or not. */
export interface TeamRow {
  key: string;
  providerId: string;
  /** "Claude Code · Claude Sonnet". */
  label: string;
  /** Null: the agent's own default model. */
  model: string | null;
  /** The thinking levels to offer. Empty: the model has no such setting. */
  efforts: Effort[];
  checked: boolean;
  /** "Best at": what the orchestrator reads to decide what to hand it. */
  description: string;
  effort: Effort | null;
  /** The project's helper this line stands for, when there already is one. */
  was: Helper | null;
  /** Why it cannot take work now ("Not installed", "Not signed in"), for a helper kept from before. */
  trouble: string | null;
}

/** The models of an agent that can be picked by name ("default" is the agent's own pick). */
function namedModels(p: ProviderInfo) {
  return p.models.filter((m) => m.id !== "default");
}

/**
 * The team table: every model of every installed agent, ticked where the project already has
 * a helper on it, then the project's helpers that match no listed model (so none is dropped
 * without the person seeing it).
 */
export function buildRows(providers: ProviderInfo[], team: Helper[]): TeamRow[] {
  const left = [...team];
  const take = (providerId: string, model: string | null): Helper | null => {
    const i = left.findIndex((h) => h.provider_id === providerId && (h.model ?? null) === model);
    return i < 0 ? null : left.splice(i, 1)[0]!;
  };
  const withEffort = (efforts: Effort[], was: Helper | null): Effort[] => (was?.effort && !efforts.includes(was.effort) ? [...efforts, was.effort] : efforts);

  const rows: TeamRow[] = [];
  for (const p of providers) {
    if (!p.installed) continue;
    const models = namedModels(p);
    const trouble = p.problem ? "Not working" : p.auth.status === "signed_out" ? "Not signed in" : null;
    if (models.length === 0) {
      const was = take(p.id, null);
      rows.push({ key: `${p.id}:`, providerId: p.id, label: `${p.name} · Its default model`, model: null, efforts: withEffort([], was), checked: !!was, description: was?.description ?? "", effort: was?.effort ?? null, was, trouble });
      continue;
    }
    for (const m of models) {
      const was = take(p.id, m.id);
      rows.push({
        key: `${p.id}:${m.id}`,
        providerId: p.id,
        label: `${p.name} · ${m.name}`,
        model: m.id,
        efforts: withEffort(m.efforts, was),
        checked: !!was,
        description: was?.description ?? m.description ?? "",
        effort: was?.effort ?? null,
        was,
        trouble,
      });
    }
  }
  for (const h of left) {
    const p = providers.find((x) => x.id === h.provider_id);
    rows.push({
      key: `was:${h.name}`,
      providerId: h.provider_id,
      label: `${p?.name ?? h.provider_id} · ${h.model ?? "Its default model"}`,
      model: h.model ?? null,
      efforts: withEffort([], h),
      checked: true,
      description: h.description,
      effort: h.effort ?? null,
      was: h,
      trouble: !p ? "Unknown agent" : !p.installed ? "Not installed" : null,
    });
  }
  return rows;
}

/** What the two suggested helpers are for, where the agent says nothing about the model itself. */
const FOR_MOST = "Most coding tasks";
const FOR_HARD = "Hard problems, design and careful review";

/**
 * A team to start with, for a project that has none: an orchestrator without helpers does
 * all the work itself. Two models of the orchestrator's own agent are ticked, an everyday one
 * and a strong one, or its default when it has no such pair. Another agent is only ever the
 * person's own choice: it would be given their code on another company's plan.
 */
export function suggestTeam(rows: TeamRow[], providers: ProviderInfo[], leader: string): TeamRow[] {
  const mine = rows.filter((r) => r.providerId === leader && !r.trouble);
  const named = (test: RegExp) => mine.find((r) => r.model && test.test(`${r.model} ${r.label.split(" · ").pop()}`));
  const standard = providers.find((p) => p.id === leader)?.models.find((m) => m.is_default)?.id;
  const most = named(/sonnet|flash|mini\b/i);
  const hard = named(/opus/i) ?? mine.find((r) => r.model === standard);
  const picks = new Map<string, string>();
  if (most) picks.set(most.key, FOR_MOST);
  if (hard && !picks.has(hard.key)) picks.set(hard.key, FOR_HARD);
  if (picks.size === 0 && mine[0]) picks.set(mine[0].key, DEFAULT_DESCRIPTION);
  return rows.map((r) => (picks.has(r.key) ? { ...r, checked: true, description: r.description || picks.get(r.key)! } : r));
}

/**
 * The project's helpers, from the ticked lines. A helper that was there keeps its name, its
 * instructions and whether it works in its own copy; a new one is named after its model.
 * `reserved` are names not to give a new helper (the ones for every project).
 */
export function teamFromRows(rows: TeamRow[], reserved: string[] = []): Helper[] {
  const checked = rows.filter((r) => r.checked);
  const taken = new Set<string>([...reserved, ...checked.flatMap((r) => (r.was ? [r.was.name] : []))]);
  return checked.map((r) => {
    const name = r.was?.name ?? helperName(r.model, r.providerId, taken);
    taken.add(name);
    return {
      name,
      provider_id: r.providerId,
      model: r.model,
      effort: r.effort,
      description: r.description.trim() || DEFAULT_DESCRIPTION,
      instructions: r.was?.instructions ?? "",
      own_copy: r.was?.own_copy ?? true,
    };
  });
}
