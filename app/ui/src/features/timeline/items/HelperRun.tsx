import { CircleStop, Users } from "lucide-react";
import { useMemo } from "react";
import { Badge, IconButton, Markdown, toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { plural } from "@/lib/format";
import type { Item, Thread } from "@/protocol";
import { useProvider, useThreadDetail, useThreadDetailStore, useThreadsStore } from "@/stores";
import { useHelpersUsage } from "@/features/team/usage";
import { useExpanded } from "../model/collapse";
import { usageText } from "../model/describe";
import { RowShell } from "../parts/RowShell";
import { ItemRow } from "./ItemRow";

type Kind = Extract<Item["kind"], { type: "tool" }>;

/** How much of a task the engine keeps on a helper's thread (`TASK_KEPT` in the engine). */
const TASK_KEPT = 2000;
const EMPTY: string[] = [];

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

/** The answer handed back to the leader, without the note about how to go on with the run. */
function answerOf(output: string | null | undefined): string | null {
  if (!output) return null;
  const at = output.lastIndexOf("\n\n[run \"");
  return (at >= 0 ? output.slice(0, at) : output).trim() || null;
}

/**
 * A task the leading agent handed to a helper: who it went to (agent and model), the task,
 * the helper's own work as it happens (its approvals are answered here), and its answer.
 */
export function HelperRun({ item }: { item: Item }) {
  const k = item.kind as Kind;
  const asked = useMemo(() => askedOf(k.input), [k.input]);
  const run = useThreadsStore((s) => runOf(s.byId, item, asked));
  const provider = useProvider(run?.provider_id);
  useThreadDetail(run?.id);
  // What the helper did for this call: a follow-up shows its own turn, not the earlier ones.
  const ids = useThreadDetailStore((s) => {
    const d = run ? s.details[run.id]?.data : undefined;
    if (!d) return "";
    const from = item.created_at - 2000;
    // A call that answered "still working" was not the end of the helper's work.
    const to = item.completed_at && !(k.output ?? "").startsWith(STILL_WORKING) ? item.completed_at + 2000 : Infinity;
    const mine = d.rootIds.filter((id) => {
      const it = d.items[id];
      return !!it && it.kind.type !== "user_message" && it.created_at >= from && it.created_at <= to;
    });
    return mine.join("\n");
  });
  const stepIds = useMemo(() => (ids ? ids.split("\n") : EMPTY), [ids]);

  const used = usageText(useHelpersUsage(item.thread_id, item.created_at, item.completed_at, run?.id ?? "-").usage);
  // The call may have answered "still working" (a long task is waited for in short calls):
  // the helper is working for as long as its own thread is.
  const early = (k.output ?? "").startsWith(STILL_WORKING);
  const runWorking = run?.status === "running" || run?.status === "needs_you";
  const running = item.status === "in_progress" || (early && runWorking);
  const needsYou = running && run?.status === "needs_you";
  // What it said in the end, when the call that started it did not wait for that.
  const lastSaid = useThreadDetailStore((s) => {
    if (!early || !run) return null;
    const d = s.details[run.id]?.data;
    if (!d) return null;
    for (let i = d.rootIds.length - 1; i >= 0; i--) {
      const it = d.items[d.rootIds[i]!];
      if (it && it.kind.type === "assistant_message" && it.created_at >= item.created_at - 2000) return it.kind.text;
    }
    return null;
  });
  const [open, toggle] = useExpanded(item.id, running);
  const name = run?.helper?.name ?? asked.helper ?? "helper";
  const model = run?.model ?? null;
  const answer = running ? null : early ? lastSaid : answerOf(k.output);

  const stop = async () => {
    if (!run) return;
    try {
      await call("turns.interrupt", { thread_id: run.id });
    } catch (e) {
      toast.error("Couldn't stop the helper", { description: errorMessage(e) });
    }
  };

  return (
    <div className="min-w-0 rounded-lg border border-border-subtle bg-surface px-1 py-0.5" data-helper-run={run?.id}>
      <RowShell
        icon={<Users />}
        label={`Helper ${name}`}
        title={
          <>
            <span className="font-medium text-fg">{asked.title ?? name}</span>
            <span className="ml-2 text-fg-subtle">{asked.title ? name : asked.task}</span>
          </>
        }
        meta={
          <>
            {needsYou ? <Badge tone="warning">Needs you</Badge> : null}
            {provider || model ? (
              <span title="The agent and model this helper runs on">
                {provider?.name ?? run?.provider_id}
                {model ? ` · ${model}` : ""}
              </span>
            ) : null}
            {run && run.workspace.kind === "worktree" && run.workspace.branch ? (
              <span className="font-mono" title={`It worked in a copy of the project of its own, on this branch (${run.workspace.path}). The leading agent merges it.`}>
                {run.workspace.branch}
              </span>
            ) : null}
            {stepIds.length ? <span>{plural(stepIds.length, "step")}</span> : null}
            {used ? <span title="What this helper used for the task">{used}</span> : null}
          </>
        }
        status={running ? "in_progress" : item.status}
        open={open || needsYou}
        onToggle={toggle}
        actions={running && run ? <IconButton size="xs" label={`Stop ${name}`} icon={<CircleStop />} onClick={() => void stop()} /> : null}
      >
        <div className="flex flex-col gap-2 pr-1 pb-1">
          <p className="text-sm whitespace-pre-wrap text-fg-muted">
            <span className="text-fg-subtle">{asked.run ? "Follow-up: " : "Task: "}</span>
            {asked.task}
          </p>
          {stepIds.length && run ? (
            <div className="flex flex-col gap-0.5 border-l-2 border-border pl-2">
              {stepIds.map((id) => (
                <ItemRow key={id} threadId={run.id} itemId={id} />
              ))}
            </div>
          ) : running ? (
            <p className="pp-shimmer-text text-sm">Starting…</p>
          ) : null}
        </div>
      </RowShell>
      {answer && !open ? (
        <div className="mt-0.5 mr-1.5 mb-1.5 ml-[30px] text-fg-muted">
          <Markdown className={item.status === "failed" ? "text-sm text-danger-text [&_p]:my-0.5 [&_p]:text-sm" : "text-sm [&_li]:text-sm [&_p]:my-0.5 [&_p]:text-sm"}>{answer}</Markdown>
        </div>
      ) : null}
    </div>
  );
}
