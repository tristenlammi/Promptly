import { GitBranch } from "lucide-react";
import { Badge } from "@/components/ui";
import { href, navigate } from "@/app/router";
import { helperTask } from "@/features/sidebar/model";
import { cn } from "@/lib/cn";
import type { Thread } from "@/protocol";
import { useThread, useThreadSummary } from "@/stores";

/** The colour of a helper's dot: working, asking, failed, or ready. */
function dotClass(t: Thread): string {
  if (t.status === "running") return "bg-accent";
  if (t.status === "needs_you") return "bg-warning";
  if (t.status === "failed") return "bg-danger";
  return "bg-success";
}

/**
 * A slim bar for the top of a helper's own thread: whose helper this is, the branch it works
 * on when it has a worktree of its own, and the way back to the thread it works for. Renders
 * nothing for any other thread, so it can be mounted above every timeline.
 */
export function HelperThreadBar({ threadId }: { threadId: string | null | undefined }) {
  const detail = useThread(threadId);
  const summary = useThreadSummary(threadId);
  const thread = detail ?? summary;
  const parent = useThreadSummary(thread?.helper?.of);
  if (!thread?.helper) return null;
  const parentId = thread.helper.of;
  const parentTitle = parent?.title ?? "Main";
  const branch = thread.workspace.kind === "worktree" ? thread.workspace.branch : null;
  return (
    <div role="note" aria-label="Helper thread" className="flex shrink-0 items-center gap-2 border-b border-border bg-sidebar px-4 py-1.5 text-sm text-fg-muted">
      <span aria-hidden className={cn("size-[7px] shrink-0 rounded-full", dotClass(thread))} />
      <p className="min-w-0 truncate">
        Helper <span className="font-medium text-fg">{thread.helper.name}</span> · {helperTask(thread)} · working for {parentTitle}
      </p>
      {branch ? (
        <Badge mono icon={<GitBranch />} className="min-w-0 shrink">
          {branch}
        </Badge>
      ) : null}
      <a
        href={href({ name: "thread", threadId: parentId })}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          navigate({ name: "thread", threadId: parentId });
        }}
        className="ml-auto shrink-0 rounded-sm text-accent-text hover:underline focus-ring"
      >
        Back to {parentTitle}
      </a>
    </div>
  );
}
