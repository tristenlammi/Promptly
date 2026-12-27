import { toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Access, Effort, Mode, ModelInfo, ProviderInfo, Thread, ThreadsUpdateParams } from "@/protocol";
import { applyTimelineEvents, OTHER_COMPUTER, upsertThread } from "@/stores";

/** What the pickers show and change about a thread, and the words for each value. */

export const EFFORT_LABELS: Record<Effort, string> = {
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

export const MODE_INFO: Record<Mode, { label: string; line: string }> = {
  build: { label: "Build", line: "Reads, edits and runs things to get the job done." },
  plan: { label: "Plan", line: "Looks around and writes a plan; changes nothing until you approve it." },
};

export const ACCESS_INFO: Record<Access, { label: string; line: string }> = {
  supervised: { label: "Supervised", line: "Asks before every edit and every command that changes something. Reading and looking around is not asked about." },
  auto_edit: { label: "Auto-edit", line: "Works in its own folder without asking: edits, builds, tests, deletes. Asks before installing, going online or touching anything outside." },
  full_access: { label: "Full access", line: "Never asks: edits files and runs any command on its own." },
};

export const ACCESS_ORDER: Access[] = ["supervised", "auto_edit", "full_access"];

/** The model the thread uses: its own, else the provider's default, else the first. */
export function currentModel(thread: Thread, provider: ProviderInfo | undefined): ModelInfo | undefined {
  const models = provider?.models ?? [];
  return models.find((m) => m.id === thread.model) ?? models.find((m) => m.is_default) ?? models[0];
}

/** The model's name, or the raw id when the provider does not list it. */
export function modelLabel(thread: Thread, provider: ProviderInfo | undefined): string {
  const m = currentModel(thread, provider);
  // Its models are known only while it is there.
  if (!m && thread.provider_id === OTHER_COMPUTER) return "Your other computer";
  if (thread.model && m?.id !== thread.model) return thread.model;
  return m?.name ?? thread.model ?? "Default model";
}

/** The effort that applies now: the thread's when the model takes it, else the model's default. */
export function currentEffort(thread: Thread, model: ModelInfo | undefined): Effort | null {
  if (!model || model.efforts.length === 0) return null;
  if (thread.effort && model.efforts.includes(thread.effort)) return thread.effort;
  return model.default_effort ?? model.efforts[0] ?? null;
}

/** Why a provider cannot be used now, in a sentence; null when it can. */
export function providerProblem(p: ProviderInfo | undefined, id?: string): string | null {
  if (!p && id === OTHER_COMPUTER) return "Turn it on and open Promptly there, or choose another model to start a new chat.";
  if (!p) return id ? `The agent "${id}" is not known on this computer.` : "This agent is not known on this computer.";
  if (!p.installed) return `${p.name} is not installed on this computer.`;
  if (p.problem) return p.problem;
  if (p.auth.status === "signed_out") return `You are not signed in to ${p.name}.`;
  return null;
}

/** Short reason for a list: "Not installed", "Not signed in". */
export function providerShortProblem(p: ProviderInfo): string | null {
  if (!p.installed) return "Not installed";
  if (p.problem) return "Can't be used";
  if (p.auth.status === "signed_out") return "Not signed in";
  return null;
}

/**
 * Changes the thread with `threads.update` and shows the answer at once. Takes effect from
 * the next turn. A failure says why in a toast.
 */
export async function updateThread(threadId: string, patch: Omit<ThreadsUpdateParams, "thread_id">): Promise<boolean> {
  try {
    const thread = await call("threads.update", { thread_id: threadId, ...patch });
    applyTimelineEvents([{ type: "thread", threadId, thread }]);
    upsertThread(thread);
    return true;
  } catch (e) {
    toast.error("Couldn't change the thread", { description: errorMessage(e) });
    return false;
  }
}

/** The patch for picking a model: its effort follows when the old one is not offered. */
export function modelPatch(thread: Thread, model: ModelInfo): Omit<ThreadsUpdateParams, "thread_id"> {
  const patch: Omit<ThreadsUpdateParams, "thread_id"> = { model: model.id };
  const effort = thread.effort;
  if (model.efforts.length && (!effort || !model.efforts.includes(effort)) && model.default_effort) {
    patch.effort = model.default_effort;
  }
  return patch;
}
