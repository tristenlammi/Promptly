import { useMemo } from "react";
import type { Helper, Thread } from "@/protocol";
import { useProjects, useProvider, useThread, useThreadsStore } from "@/stores";
import { useSettingsStore } from "@/stores/settings";

const NONE: Helper[] = [];

/** The helpers for every project and the project's own; a project's replaces one of the same name. */
export function mergeTeam(all: readonly Helper[], project: readonly Helper[]): Helper[] {
  return [...all.filter((h) => !project.some((p) => p.name === h.name)), ...project];
}

/** The team a thread's agent has. Empty for a side chat and for a helper's own run. */
export function useTeam(thread: Thread | undefined): Helper[] {
  const all = useSettingsStore((s) => s.settings?.team) ?? NONE;
  const { projects } = useProjects();
  const mine = projects.find((p) => p.id === thread?.project_id)?.team ?? NONE;
  const leads = !!thread && !thread.side_of && !thread.helper;
  return useMemo(() => (leads ? mergeTeam(all, mine) : NONE), [leads, all, mine]);
}

/**
 * A message that hands its task straight to a helper: `@name` first, then the task. `null`
 * when the message is for the thread's own agent (a file is mentioned the same way, so the
 * name must be a helper's).
 */
export function handover(text: string, team: readonly Helper[]): { helper: string; task: string } | null {
  const m = /^\s*@([a-z0-9][a-z0-9-]*)\s+([\s\S]*\S)\s*$/.exec(text);
  if (!m || !team.some((h) => h.name === m[1])) return null;
  return { helper: m[1]!, task: m[2]! };
}

/**
 * Whether the thread's agent only coordinates: it has a team, its agent can lead one, and
 * the person has not turned that off. It then hands the work to helpers, who work in the
 * background, and is itself always free to talk (so a side chat has no use there).
 */
export function useCoordinates(threadId: string | null | undefined): boolean {
  const thread = useThread(threadId ?? "");
  const team = useTeam(thread);
  const provider = useProvider(thread?.provider_id);
  const on = useSettingsStore((s) => s.settings?.orchestrate) ?? true;
  return on && team.length > 0 && !!provider?.capabilities.team_lead;
}

/** Whether the thread has a team, or had helpers work for it: the Team tab is shown then. */
export function useHasTeam(threadId: string | null | undefined): boolean {
  const thread = useThread(threadId ?? "");
  const team = useTeam(thread);
  const ran = useThreadsStore((s) => !!threadId && Object.values(s.byId).some((t) => t.helper?.of === threadId));
  return team.length > 0 || ran;
}

/**
 * Whether a thread belongs to a team: it has one to lead, or it is a helper's own run. An
 * "always" answer there is for the whole team, kept by the app, not for the one agent.
 */
export function useInTeam(threadId: string | null | undefined): boolean {
  const thread = useThread(threadId ?? "");
  const helper = useThreadsStore((s) => !!threadId && !!s.byId[threadId]?.helper);
  const team = useTeam(thread);
  return helper || !!thread?.helper || team.length > 0;
}
