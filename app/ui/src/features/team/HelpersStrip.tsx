import { CircleStop, Users } from "lucide-react";
import { Badge, IconButton, Spinner, toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Thread } from "@/protocol";
import { useProviders, useThreadsStore } from "@/stores";

/** The helper runs of a thread that are working (or waiting for a yes) now, oldest first. */
export function workingRuns(byId: Record<string, Thread>, threadId: string): Thread[] {
  return Object.values(byId)
    .filter((t) => t.helper?.of === threadId && (t.status === "running" || t.status === "needs_you"))
    .sort((a, b) => a.created_at - b.created_at);
}

async function stop(run: Thread) {
  try {
    await call("turns.interrupt", { thread_id: run.id });
  } catch (e) {
    toast.error("Couldn't stop the helper", { description: errorMessage(e) });
  }
}

/**
 * The helpers working for this thread right now, above the message box: who, on which agent
 * and model, what they were asked, and a way to stop each. Their work itself is in the thread.
 */
export function HelpersStrip({ threadId }: { threadId: string }) {
  // One string, so the strip redraws only when the list or a status changes.
  const key = useThreadsStore((s) =>
    workingRuns(s.byId, threadId)
      .map((t) => `${t.id}:${t.status}`)
      .join("\n"),
  );
  const providers = useProviders();
  if (!key) return null;
  const byId = useThreadsStore.getState().byId;
  const runs = key.split("\n").flatMap((k) => byId[k.slice(0, k.lastIndexOf(":"))] ?? []);
  return (
    <div role="status" aria-label="Helpers working" className="mb-1.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs">
      <div className="mb-1 flex items-center gap-2 text-fg-muted">
        <Users className="size-3.5 shrink-0" aria-hidden />
        <span className="font-medium text-fg">{runs.length === 1 ? "1 helper working" : `${runs.length} helpers working`}</span>
        {runs.length > 1 ? (
          <button type="button" className="ml-auto rounded-xs text-fg-subtle hover:text-fg focus-ring" onClick={() => runs.forEach((r) => void stop(r))}>
            Stop all
          </button>
        ) : null}
      </div>
      <ul className="flex flex-col gap-0.5">
        {runs.map((r) => {
          const provider = providers.find((p) => p.id === r.provider_id);
          return (
            <li key={r.id} className="flex min-w-0 items-center gap-2">
              {r.status === "needs_you" ? <Badge tone="warning">Needs you</Badge> : <Spinner size="xs" label="Working" />}
              <span className="shrink-0 font-medium text-fg">{r.helper?.name}</span>
              <span className="shrink-0 text-fg-subtle">
                {provider?.name ?? r.provider_id}
                {r.model ? ` · ${r.model}` : ""}
              </span>
              <span className="min-w-0 flex-1 truncate text-fg-muted" title={r.helper?.task}>
                {r.helper?.task}
              </span>
              <IconButton size="xs" label={`Stop ${r.helper?.name ?? "the helper"}`} icon={<CircleStop />} onClick={() => void stop(r)} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
