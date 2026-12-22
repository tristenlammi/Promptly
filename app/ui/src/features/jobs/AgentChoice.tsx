import { Field, Select, type SelectOption } from "@/components/ui";
import { EFFORT_LABELS, providerShortProblem } from "@/features/composer/threadSettings";
import type { Effort, JobAgent, ProviderInfo } from "@/protocol";
import { useUsage } from "@/stores/providers";

/** Select items need a value: this one stands for "its own default". */
const DEFAULT = "\u0000default";

/** The models of an agent that can be picked by name ("default" is the agent's own pick). */
const named = (p: ProviderInfo | undefined) => (p?.models ?? []).filter((m) => m.id !== "default");

/** "Claude Code · Sonnet 5.5", for a line of text. */
export function agentName(providers: ProviderInfo[], agent: { provider_id: string; model?: string | null }): string {
  const p = providers.find((x) => x.id === agent.provider_id);
  const model = agent.model && agent.model !== "default" ? (p?.models.find((m) => m.id === agent.model)?.name ?? agent.model) : null;
  return [p?.name ?? agent.provider_id, model ?? "its default model"].join(" · ");
}

/**
 * Whose subscription something is done with, and on which model. `others`: what can be picked
 * in place of a subscription, by its value (`other` is the one picked).
 */
export function AgentChoice({
  id,
  what,
  providers,
  agent,
  other,
  others,
  onChange,
}: {
  id: string;
  /** What it is for, for the names of the fields: "Work", "Check". */
  what: string;
  providers: ProviderInfo[];
  agent: JobAgent | null;
  other: string;
  others: SelectOption[];
  onChange: (picked: { agent: JobAgent } | { other: string }) => void;
}) {
  const { limits } = useUsage();
  const provider = agent ? providers.find((p) => p.id === agent.provider_id) : undefined;
  const models = named(provider);
  const model = agent?.model && agent.model !== "default" ? agent.model : DEFAULT;
  const efforts = (model === DEFAULT ? provider?.models.find((m) => m.is_default) : provider?.models.find((m) => m.id === model))?.efforts ?? [];
  const usedText = (p: ProviderInfo) => {
    const now = Date.now();
    const known = (limits[p.id]?.windows ?? []).filter((w) => w.used_percent != null && (w.resets_at == null || w.resets_at > now));
    return known.length ? `Used now: ${known.map((w) => `${w.label} ${Math.round(w.used_percent!)}%`).join(", ")}` : undefined;
  };
  const subscriptions: SelectOption[] = providers
    .filter((p) => p.installed || p.id === agent?.provider_id)
    .map((p) => {
      const problem = providerShortProblem(p);
      return { value: `agent:${p.id}`, label: p.name, description: problem ?? usedText(p), disabled: problem !== null };
    });
  if (agent && !provider) subscriptions.push({ value: `agent:${agent.provider_id}`, label: agent.provider_id, description: "Not known on this computer", disabled: true });
  const modelOptions: SelectOption[] = [{ value: DEFAULT, label: "Its default" }, ...models.map((m) => ({ value: m.id, label: m.name, description: m.description ?? undefined }))];
  if (model !== DEFAULT && !models.some((m) => m.id === model)) modelOptions.push({ value: model, label: model });

  return (
    <div className="flex flex-wrap items-end gap-3">
      <Field label="Subscription" htmlFor={`${id}-agent`}>
        <Select
          id={`${id}-agent`}
          aria-label={`${what}: subscription`}
          value={agent ? `agent:${agent.provider_id}` : other}
          onChange={(v) => onChange(v.startsWith("agent:") ? { agent: { provider_id: v.slice(6), model: null, effort: null } } : { other: v })}
          options={[...others, ...subscriptions]}
        />
      </Field>
      {agent ? (
        <>
          <Field label="Model" htmlFor={`${id}-model`}>
            <Select
              id={`${id}-model`}
              aria-label={`${what}: model`}
              value={model}
              onChange={(v) => onChange({ agent: { ...agent, model: v === DEFAULT ? null : v, effort: null } })}
              options={modelOptions}
            />
          </Field>
          {efforts.length ? (
            <Field label="Effort" htmlFor={`${id}-effort`}>
              <Select
                id={`${id}-effort`}
                aria-label={`${what}: effort`}
                value={agent.effort ?? DEFAULT}
                onChange={(v) => onChange({ agent: { ...agent, effort: v === DEFAULT ? null : (v as Effort) } })}
                options={[{ value: DEFAULT, label: "Its default" }, ...efforts.map((e) => ({ value: e as string, label: EFFORT_LABELS[e] }))]}
              />
            </Field>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
