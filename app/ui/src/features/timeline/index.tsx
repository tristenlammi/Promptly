import { AtSign, ImageIcon, MessageSquareText, RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui";
import { loadThreadDetail, useThread, useThreadDetail } from "@/stores";
import { TimelineList, useRows } from "./TimelineList";
import "./timeline.css";

/**
 * FEATURE SLOT: timeline. The centre of a thread: everything the person and the agent said
 * and did, grouped by turn, virtualised, following the end while the agent works.
 */
export function Timeline({
  threadId,
  side = false,
  empty,
}: {
  threadId: string;
  /** The timeline of a side chat, beside the thread's own: it leaves the thread's shortcuts and commands alone. */
  side?: boolean;
  /** What to show while nothing has been said, instead of the new-thread welcome. */
  empty?: ReactNode;
}) {
  const { status, error } = useThreadDetail(threadId);
  const rows = useRows(threadId);

  if (!rows.length) {
    if (status === "error") return <ErrorState message={error} onRetry={() => void loadThreadDetail(threadId)} />;
    if (status !== "ready") return <TimelineSkeleton />;
    return empty ? <div className="flex h-full items-center justify-center">{empty}</div> : <NewThread threadId={threadId} />;
  }
  return <TimelineList key={threadId} threadId={threadId} rows={rows} side={side} />;
}

/** What a thread looks like while it loads: a message, some rows, an answer. */
export function TimelineSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-5 py-6" role="status" aria-label="Loading the thread">
      <div className="flex justify-end">
        <Skeleton className="h-12 w-2/3 rounded-xl" />
      </div>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-4 w-56" />
        <Skeleton className="h-4 w-48" />
      </div>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-4/5" />
      </div>
      <Skeleton className="h-3 w-32" />
    </div>
  );
}

/** A thread with nothing in it yet. */
function NewThread({ threadId }: { threadId: string }) {
  const thread = useThread(threadId);
  const where = thread?.workspace.branch ? `on ${thread.workspace.branch}` : null;
  return (
    <div className="flex h-full items-center justify-center">
      <EmptyState
        icon={<MessageSquareText />}
        title="What should we work on?"
        description={
          <div className="flex flex-col gap-3">
            <p>
              Describe the change, the bug or the question below{where ? `, and the agent works ${where}` : ""}. Everything it
              reads, runs and edits shows up here as it happens.
            </p>
            <ul className="flex flex-col gap-1.5 text-left text-xs text-fg-subtle">
              <li className="flex items-center gap-2">
                <AtSign className="size-3.5 shrink-0" aria-hidden /> Type @ to point at a file or folder.
              </li>
              <li className="flex items-center gap-2">
                <ImageIcon className="size-3.5 shrink-0" aria-hidden /> Paste or drop a screenshot, a spec or a log to show what you mean.
              </li>
              <li className="flex items-center gap-2">
                <RotateCcw className="size-3.5 shrink-0" aria-hidden /> Every turn keeps a saved point you can rewind to.
              </li>
            </ul>
          </div>
        }
      />
    </div>
  );
}
