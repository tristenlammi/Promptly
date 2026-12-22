import type { ProviderInfo, Thread } from "@/protocol";
import { isProviderReady } from "@/stores";

/** The scripted demo agent: harmless, but never what a person gets without asking for it. */
const DEMO_PROVIDER = "fake";

/**
 * Which agent a new thread starts with, so a real one never starts by accident:
 * 1. the person's own choice (the project's, else the app's) when it can be used;
 * 2. else the agent the most recent thread used, when it can be used;
 * 3. else none: the person picks. The one exception is a demo agent that is the only agent
 *    ready, which costs nothing.
 * The demo agent is never found by rule 2 while a real agent is ready. Returns null for none.
 */
export function defaultProviderId({
  providers,
  projectDefault,
  settingsDefault,
  threads,
}: {
  providers: readonly ProviderInfo[];
  projectDefault?: string | null;
  settingsDefault?: string | null;
  threads: readonly Pick<Thread, "provider_id" | "created_at">[];
}): string | null {
  const ready = providers.filter(isProviderReady);
  const usable = (id: string | null | undefined): id is string => !!id && ready.some((p) => p.id === id);
  const own = [projectDefault, settingsDefault].find(usable);
  if (own) return own;
  const realReady = ready.some((p) => p.id !== DEMO_PROVIDER);
  let recent: Pick<Thread, "provider_id" | "created_at"> | undefined;
  for (const t of threads) if (!recent || t.created_at > recent.created_at) recent = t;
  if (recent && usable(recent.provider_id) && (recent.provider_id !== DEMO_PROVIDER || !realReady)) return recent.provider_id;
  if (ready.length === 1 && ready[0]!.id === DEMO_PROVIDER) return DEMO_PROVIDER;
  return null;
}
