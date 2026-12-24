import { CircleAlert, PanelRight, Users } from "lucide-react";
import { useMemo } from "react";
import { Badge, Spinner } from "@/components/ui";
import { helperTask } from "@/features/sidebar/model";
import { showHelper } from "@/features/team/focus";
import type { Item, Thread } from "@/protocol";
import { useProvider, useThreadsStore } from "@/stores";

type Kind = Extract<Item["kind"], { type: "tool" }>;

/** How much of a task the engine keeps on a helper's thread (`TASK_KEPT` in the engine). */
const TASK_KEPT = 2000;

/** Is this the leading agent handing a task to one of the team's helpers? */
export function isDelegation(item: Item): boolean {
  return item.kind.type === "tool" && item.kind.server === "team" && item.kind.name === "delegate";
}

interface Asked {
  helper: string | null;
  /** The task in a few words. */
  title: string | null;
  task: string;
  run: string | null;
}

export function askedOf(input: unknown): Asked {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return { helper: text(o.helper), title: text(o.title), task: text(o.task) ?? "", run: text(o.run) };
}

/** A task as the engine keeps it on the helper's thread: cut, with "…" when cut. */
function kept(task: string): string {
  const chars = [...task.trim()];
  return chars.length <= TASK_KEPT ? chars.join("") : `${chars.slice(0, TASK_KEPT).join("").trimEnd()}…`;
}

/**
 * The helper's thread a delegation started (or went on with): the one named, or the one of
 * this thread with that helper and task that started nearest to the call.
 */
export function runOf(threads: Record<string, Thread>, item: Item, asked: Asked): Thread | undefined {
  if (asked.run) {
    const named = threads[asked.run];
    return named?.helper?.of === item.thread_id ? named : undefined;
  }
  const task = kept(asked.task);
  let best: Thread | undefined;
  for (const t of Object.values(threads)) {
    if (t.helper?.of !== item.thread_id || t.helper.name !== asked.helper || t.helper.task !== task) continue;
    if (!best || Math.abs(t.created_at - item.created_at) < Math.abs(best.created_at - item.created_at)) best = t;
  }
  return best;
}

/** What a tool call's answer starts with when the helper had not finished yet (the engine's `STILL_WORKING`). */
const STILL_WORKING = "[still working]";

/**
 * A task the leading agent handed to a helper, as one line: what it is, who has it and how it
 * stands. The helper's own work and its answer are in the side panel, which the line opens:
 * the chat stays between the person and the agent they talk to.
 */
export function HelperRun({ item }: { item: Item }) {
  const k = item.kind as Kind;
  const asked = useMemo(() => askedOf(k.input), [k.input]);
  const run = useThreadsStore((s) => runOf(s.byId, item, asked));
  const provider = useProvider(run?.provider_id);
  // The call may have answered "still working" (a long task is waited for in short calls):
  // the helper is working for as long as its own thread is.
  const early = (k.output ?? "").startsWith(STILL_WORKING);
  const running = item.status === "in_progress" || (early && (run?.status === "running" || run?.status === "needs_you"));
  const failed = item.status === "failed";
  const name = run?.helper?.name ?? asked.helper ?? "helper";
  const title = asked.title ?? (run ? helperTask(run) : asked.task);
  return (
    <button
      type="button"
      data-helper-run={run?.id}
      onClick={() => showHelper(run?.id)}
      title={failed && k.output ? k.output : "Show this helper's work in the side panel"}
      className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-sm text-fg-muted transition-colors duration-100 hover:bg-hover focus-ring"
    >
      <span className="flex size-4 shrink-0 items-center justify-center text-fg-subtle [&_svg]:size-3.5">{running ? <Spinner size="xs" label="Working" /> : <Users aria-hidden />}</span>
      <span className="min-w-0 flex-1 truncate text-left">
        {asked.run ? "Follow-up for a helper" : "Handed to a helper"}: <span className="text-fg">{title}</span>
      </span>
      {running && run?.status === "needs_you" ? <Badge tone="warning">Needs you</Badge> : null}
      {failed ? <CircleAlert aria-label="Failed" className="size-3.5 shrink-0 text-danger-text" /> : null}
      <span className="max-w-[40%] shrink-0 truncate text-xs text-fg-subtle">
        {name}
        {provider ? ` · ${provider.name}` : ""}
      </span>
      <PanelRight className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
    </button>
  );
}
