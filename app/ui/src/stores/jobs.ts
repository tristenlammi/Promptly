import { useEffect } from "react";
import { create } from "zustand";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { JobRun, JobsListResult } from "@/protocol";
import type { LoadStatus } from "./types";

/** What is known of one project's repeat jobs. `data` stays while it is read again. */
export interface JobsEntry {
  data: JobsListResult | null;
  status: LoadStatus;
  error: string | null;
}

export interface JobsStore {
  /** By project id: only the projects whose jobs were asked for. */
  byProject: Record<string, JobsEntry>;
}

export const useJobsStore = create<JobsStore>(() => ({ byProject: {} }));

/** The latest asking per project: an answer that comes after a newer one was sent is dropped. */
const asked = new Map<string, number>();

function put(projectId: string, patch: Partial<JobsEntry>): void {
  useJobsStore.setState((s) => ({
    byProject: { ...s.byProject, [projectId]: { ...(s.byProject[projectId] ?? { data: null, status: "idle", error: null }), ...patch } },
  }));
}

/** Reads a project's jobs as the engine has them. Never throws: the error is kept in the store. */
export async function loadJobs(projectId: string): Promise<void> {
  const n = (asked.get(projectId) ?? 0) + 1;
  asked.set(projectId, n);
  if (!useJobsStore.getState().byProject[projectId]?.data) put(projectId, { status: "loading" });
  try {
    const data = await call("jobs.list", { project_id: projectId });
    if (asked.get(projectId) === n) put(projectId, { data, status: "ready", error: null });
  } catch (e) {
    if (asked.get(projectId) === n) put(projectId, { status: "error", error: errorMessage(e) });
  }
}

/** `jobs.changed`: read again, if anything here shows that project's jobs. */
export function jobsChanged(projectId: string): void {
  if (useJobsStore.getState().byProject[projectId]) void loadJobs(projectId);
}

/** Reads again the jobs of every project asked for so far (after the connection came back). */
export async function reloadJobs(): Promise<void> {
  await Promise.all(Object.keys(useJobsStore.getState().byProject).map(loadJobs));
}

/** A project's jobs, read the first time they are asked for and again on `jobs.changed`. */
export function useJobsEntry(projectId: string | null | undefined): JobsEntry | undefined {
  const entry = useJobsStore((s) => (projectId ? s.byProject[projectId] : undefined));
  const missing = !entry;
  useEffect(() => {
    if (projectId && missing) void loadJobs(projectId);
  }, [projectId, missing]);
  return entry;
}

const NO_RUNS: JobRun[] = [];

/** Every time a job was done in a project, the newest first. Empty while unknown. */
export function useJobRuns(projectId: string | null | undefined): JobRun[] {
  return useJobsEntry(projectId)?.data?.runs ?? NO_RUNS;
}

/** How many jobs' work waits to be merged, or report to be read, in a project: the count for a badge. */
export function useJobsReady(projectId: string | null | undefined): number {
  return useJobRuns(projectId).reduce((n, r) => n + (r.state === "proposed" || r.state === "reported" ? 1 : 0), 0);
}
