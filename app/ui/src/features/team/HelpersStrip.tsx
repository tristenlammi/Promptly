import { ChevronRight } from "lucide-react";
import { Badge, Spinner } from "@/components/ui";
import type { Thread } from "@/protocol";
import { useThreadsStore } from "@/stores";
import { helperTask } from "@/features/sidebar/model";
import { toggleTeam } from "./focus";

/** The helper runs of a thread that are working (or waiting for a yes) now, oldest first. */
export function workingRuns(byId: Record<string, Thread>, threadId: string): Thread[] {
  return Object.values(byId)
    .filter((t) => t.helper?.of === threadId && (t.status === "running" || t.status === "needs_you"))
    .sort((a, b) => a.created_at - b.created_at);
}

/**
 * One line above the message box while helpers work for this thread. It opens the team in the
 * side panel, where their work is followed, answered and stopped: none of it is in the chat.
 */
export function HelpersStrip({ threadId }: { threadId: string }) {
  // One string, so the line redraws only when the list or a status changes.
  const key = useThreadsStore((s) =>
    workingRuns(s.byId, threadId)
      .map((t) => `${t.id}:${t.status}`)
      .join("\n"),
  );
  if (!key) return null;
  const byId = useThreadsStore.getState().byId;
  const runs = key.split("\n").flatMap((k) => byId[k.slice(0, k.lastIndexOf(":"))] ?? []);
  const waiting = runs.filter((r) => r.status === "needs_you").length;
  const tasks = runs.map(helperTask).join(", ");
  return (
    <div role="status" aria-label="Helpers working" className="min-w-0">
      <button
        type="button"
        onClick={toggleTeam}
        title={`${tasks}\nShow their work in the side panel`}
        className="flex h-6 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-xs text-fg-subtle hover:bg-hover hover:text-fg focus-ring"
      >
        <Spinner size="xs" label="Working" />
        <span className="shrink-0 font-medium text-fg-muted">{runs.length === 1 ? "1 helper working" : `${runs.length} helpers working`}</span>
        {waiting ? <Badge tone="warning">{waiting === 1 ? "1 needs you" : `${waiting} need you`}</Badge> : null}
        <span className="min-w-0 flex-1 truncate text-left">{tasks}</span>
        <ChevronRight className="size-3.5 shrink-0" aria-hidden />
      </button>
    </div>
  );
}
