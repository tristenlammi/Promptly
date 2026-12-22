import { useEffect } from "react";
import { create } from "zustand";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { IssuesListResult } from "@/protocol";
import type { LoadStatus } from "./types";

/** What is known of one project's issues. `data` stays while it is read again. */
export interface IssuesEntry {
  data: IssuesListResult | null;
  status: LoadStatus;
  error: string | null;
}

export interface IssuesStore {
  /** By project id: only the projects whose issues were asked for. */
  byProject: Record<string, IssuesEntry>;
}

export const useIssuesStore = create<IssuesStore>(() => ({ byProject: {} }));

/** The latest asking per project: an answer that comes after a newer one was sent is dropped. */
const asked = new Map<string, number>();

function put(projectId: string, patch: Partial<IssuesEntry>): void {
  useIssuesStore.setState((s) => ({
    byProject: { ...s.byProject, [projectId]: { ...(s.byProject[projectId] ?? { data: null, status: "idle", error: null }), ...patch } },
  }));
}

async function fetchIssues(projectId: string, method: "issues.list" | "issues.refresh"): Promise<void> {
  const n = (asked.get(projectId) ?? 0) + 1;
  asked.set(projectId, n);
  if (!useIssuesStore.getState().byProject[projectId]?.data) put(projectId, { status: "loading" });
  const data = await call(method, { project_id: projectId });
  if (asked.get(projectId) === n) put(projectId, { data, status: "ready", error: null });
}

/** Reads a project's issues as the engine has them. Never throws: the error is kept in the store. */
export async function loadIssues(projectId: string): Promise<void> {
  try {
    await fetchIssues(projectId, "issues.list");
  } catch (e) {
    put(projectId, { status: "error", error: errorMessage(e) });
  }
}

/** Has the engine read the project's sources now. Throws what the engine says when it can't. */
export function refreshIssues(projectId: string): Promise<void> {
  return fetchIssues(projectId, "issues.refresh");
}

/** `issues.changed`: read again, if anything here shows that project's issues. */
export function issuesChanged(projectId: string): void {
  if (useIssuesStore.getState().byProject[projectId]) void loadIssues(projectId);
}

/** Reads again the issues of every project asked for so far (after the connection came back). */
export async function reloadIssues(): Promise<void> {
  await Promise.all(Object.keys(useIssuesStore.getState().byProject).map(loadIssues));
}

/**
 * A project's issues, read the first time they are asked for and again on `issues.changed`.
 * With `enabled` false nothing is read (issues are off for the project, or there is none).
 */
export function useIssuesEntry(projectId: string | null | undefined, enabled = true): IssuesEntry | undefined {
  const entry = useIssuesStore((s) => (projectId ? s.byProject[projectId] : undefined));
  const missing = !entry;
  useEffect(() => {
    if (projectId && enabled && missing) void loadIssues(projectId);
  }, [projectId, enabled, missing]);
  return enabled ? entry : undefined;
}

/** How many fixes wait to be merged in a project: the count for a badge. 0 while unknown or off. */
export function useFixesReady(projectId: string | null | undefined, enabled: boolean): number {
  useIssuesEntry(projectId, enabled);
  return useIssuesStore((s) => {
    if (!projectId || !enabled) return 0;
    return s.byProject[projectId]?.data?.issues.reduce((n, i) => n + (i.state === "proposed" ? 1 : 0), 0) ?? 0;
  });
}
