import { useThread } from "@/stores/threadDetail";
import { useThreadSummary } from "@/stores/threads";

/** The folder a thread works in: the project's, or a helper's own copy of it. */
export function useThreadRoot(threadId: string | null | undefined): string | null {
  const detail = useThread(threadId ?? null);
  const summary = useThreadSummary(threadId);
  return detail?.workspace.path ?? summary?.workspace.path ?? null;
}
