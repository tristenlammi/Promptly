import { useMemo } from "react";
import type { WorkspaceRef } from "@/protocol";
import { useThread } from "@/stores/threadDetail";
import { useThreadSummary } from "@/stores/threads";
import { useRoute } from "./router";

/** The thread the route shows, if any. */
export function useCurrentThreadId(): string | null {
  const r = useRoute();
  return r.name === "thread" ? r.threadId : null;
}

/** The project in view: the route's, or the shown thread's. */
export function useCurrentProjectId(): string | null {
  const r = useRoute();
  const threadId = r.name === "thread" ? r.threadId : null;
  const detail = useThread(threadId);
  const summary = useThreadSummary(threadId);
  if (r.name === "project" || r.name === "project-setup") return r.projectId;
  return detail?.project_id ?? summary?.project_id ?? null;
}

/**
 * The workspace the side panels and the terminal work in: the shown thread's (its worktree,
 * or the project's folder), else the shown project's.
 */
export function useCurrentWorkspace(): WorkspaceRef | null {
  const r = useRoute();
  const threadId = r.name === "thread" ? r.threadId : null;
  const projectId = r.name === "project" || r.name === "project-setup" ? r.projectId : null;
  return useMemo<WorkspaceRef | null>(() => {
    if (threadId) return { kind: "thread", thread_id: threadId };
    if (projectId) return { kind: "project", project_id: projectId };
    return null;
  }, [threadId, projectId]);
}
