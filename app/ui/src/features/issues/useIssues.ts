import { useCallback } from "react";
import type { IssuesListResult } from "@/protocol";
import { loadIssues, refreshIssues, useIssuesEntry, type LoadStatus } from "@/stores";

export interface IssuesView {
  /** What the engine last said. Null until the first answer, and while issues are off. */
  data: IssuesListResult | null;
  status: LoadStatus;
  /** Why the list could not be read, in the engine's words. */
  error: string | null;
  /** Has the engine read GitHub and the log files now. Rejects with what the engine says. */
  refresh: () => Promise<void>;
  /** Reads the list again as the engine has it. */
  reload: () => Promise<void>;
}

/**
 * A project's issues: read once, and again whenever the engine says they changed
 * (`issues.changed`, wired in the stores' sync). Nothing is read while `enabled` is false.
 */
export function useIssues(projectId: string | null | undefined, enabled = true): IssuesView {
  const entry = useIssuesEntry(projectId, enabled);
  const refresh = useCallback(() => (projectId ? refreshIssues(projectId) : Promise.resolve()), [projectId]);
  const reload = useCallback(() => (projectId ? loadIssues(projectId) : Promise.resolve()), [projectId]);
  return { data: entry?.data ?? null, status: entry?.status ?? "idle", error: entry?.error ?? null, refresh, reload };
}
