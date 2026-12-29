import { GitBranch, Laptop } from "lucide-react";
import { Fragment, useState } from "react";
import { Button, Popover, toast, Tooltip } from "@/components/ui";
import { UsagePopoverContent } from "@/features/usage/UsagePopoverContent";
import { shortName, windowsFor } from "@/features/usage/usage";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { cn } from "@/lib/cn";
import { compactNumber, resetsIn } from "@/lib/format";
import type { RateWindow, Thread } from "@/protocol";
import { useGitStatus, useProvider, useRateLimits, useRunningTurn } from "@/stores";

/**
 * The quiet line under the composer: how full the context is, the plan's limits when the
 * provider says, and where the agent works.
 */
export function StatusLine({ thread }: { thread: Thread }) {
  return (
    // On a phone over the box, which has the place at the bottom.
    <div className="flex min-h-5 min-w-0 items-center gap-3 px-1 pt-1.5 text-2xs text-fg-subtle max-[720px]:order-first max-[720px]:px-3 max-[720px]:pb-1.5 max-[720px]:pt-0">
      <WorkspaceLabel thread={thread} />
      <span className="flex-1" />
      <RateLimitsLabel providerId={thread.provider_id} model={thread.model} projectId={thread.project_id} />
      <ContextMeter thread={thread} />
    </div>
  );
}

function WorkspaceLabel({ thread }: { thread: Thread }) {
  const stored = thread.workspace;
  // The branch checked out now (someone may have switched it since the thread was made).
  const live = useGitStatus({ kind: "thread", thread_id: thread.id })?.git?.branch;
  const ws = { ...stored, branch: live ?? stored.branch };
  const kind = ws.kind === "worktree" ? "Worktree" : "Local";
  const tip = ws.kind === "worktree" ? `Its own worktree at ${ws.path}${ws.base_branch ? `, made from ${ws.base_branch}` : ""}` : `The project's folder, ${ws.path}`;
  return (
    <Tooltip content={tip} side="top" align="start">
      <span tabIndex={0} className="flex min-w-0 items-center gap-1 rounded-xs focus-ring" aria-label={`Workspace: ${kind}${ws.branch ? `, branch ${ws.branch}` : ""}`}>
        {ws.kind === "worktree" ? <GitBranch className="size-3 shrink-0" /> : <Laptop className="size-3 shrink-0" />}
        <span className="shrink-0">{kind}</span>
        {ws.branch ? (
          <>
            <span aria-hidden>·</span>
            <span className="min-w-0 truncate font-mono">{ws.branch}</span>
          </>
        ) : null}
      </span>
    </Tooltip>
  );
}

const resetText = (at: number | null | undefined) => resetsIn(at);

function windowTone(w: RateWindow): string {
  const pct = w.used_percent;
  if (pct != null) return pct >= 95 ? "text-danger-text" : pct >= 80 ? "text-warning-text" : "";
  if (w.status === "rejected") return "text-danger-text";
  if (w.status === "warning") return "text-warning-text";
  return "";
}

/**
 * How much of the agent's subscription is used, of what the conversation's model counts
 * against, said in full: "Claude week 30% used". Opens to
 * every subscription as a meter.
 */
function RateLimitsLabel({ providerId, model, projectId }: { providerId: string; model: string | null | undefined; projectId: string | null }) {
  const [open, setOpen] = useState(false);
  const limits = useRateLimits(providerId);
  const provider = useProvider(providerId);
  const windows = windowsFor(limits, provider, model);
  if (!windows.length) return null;
  const name = provider ? shortName(provider) : "Subscription";
  const said = (w: RateWindow) => (w.used_percent != null ? `${Math.round(w.used_percent)}% used` : (w.status ?? "no figure given"));
  const tip = `${name} subscription: ${windows
    .map((w) => {
      const reset = resetText(w.resets_at);
      return `${w.label} ${said(w)}${reset ? `, ${reset}` : ""}`;
    })
    .join("; ")}`;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      align="end"
      className="w-[27rem] max-w-[calc(100vw-16px)] p-3"
      trigger={
        <button type="button" aria-label={tip} title={tip} className="flex min-w-0 shrink items-center gap-1 truncate rounded-xs tabular-nums hover:text-fg focus-ring">
          <span>{name}</span>
          {windows.map((w, i) => (
            <Fragment key={w.label}>
              {i > 0 ? <span aria-hidden>·</span> : null}
              <span className={windowTone(w)}>
                {w.label} {said(w)}
              </span>
            </Fragment>
          ))}
        </button>
      }
    >
      <UsagePopoverContent projectId={projectId} />
    </Popover>
  );
}

/**
 * A thin ring for how full the context window is. Opens to the numbers and, where the agent
 * has the commands for it, a look at what is taking the room and a way to free some.
 */
export function ContextMeter({ thread }: { thread: Thread }) {
  const [open, setOpen] = useState(false);
  const provider = useProvider(thread.provider_id);
  const running = useRunningTurn(thread.id) !== undefined;
  const used = thread.usage?.context_used;
  const size = thread.usage?.context_window;
  if (used == null || !size) return null;
  const ratio = Math.min(1, used / size);
  const pct = Math.round(ratio * 100);
  const r = 5.5;
  const c = 2 * Math.PI * r;
  const tone = ratio >= 0.9 ? "text-danger" : ratio >= 0.75 ? "text-warning" : "text-fg-muted";
  const tip = `Context: ${compactNumber(used)} of ${compactNumber(size)} tokens (${pct}%)`;
  const names = (provider?.capabilities.slash_commands ?? []).map((c) => c.name);
  const canCompact = names.includes("compact");
  // Claude Code answers /context itself (no model is asked) but does not list it.
  const canExplain = names.includes("context") || (canCompact && thread.provider_id === "claude");
  const side = !!thread.side_of || !!thread.helper;

  const say = async (command: string) => {
    setOpen(false);
    try {
      await call("turns.start", { thread_id: thread.id, input: [{ type: "text", text: command }] });
    } catch (e) {
      toast.error("Couldn't send that", { description: errorMessage(e) });
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      align="end"
      className="w-72 max-w-[calc(100vw-16px)] p-3"
      trigger={
        <button
          type="button"
          role="meter"
          aria-label="Context used"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuetext={tip}
          title={tip}
          className="flex shrink-0 items-center gap-1 rounded-xs tabular-nums hover:text-fg focus-ring"
        >
          <svg viewBox="0 0 14 14" className={cn("size-3.5 -rotate-90", tone)} aria-hidden>
            <circle cx="7" cy="7" r={r} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
            <circle cx="7" cy="7" r={r} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray={`${c * ratio} ${c}`} />
          </svg>
          {/* Says which number this is, beside the subscription's. */}
          <span className="hidden sm:inline">context</span>
          <span>{pct}%</span>
        </button>
      }
    >
      <div className="text-sm font-medium text-fg">Context</div>
      <p className="mt-0.5 text-xs text-fg-muted">
        {compactNumber(used)} of {compactNumber(size)} tokens used ({pct}%). This is what the agent can hold in mind at once: the conversation, the files it
        has read and its tools.
      </p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-subtle" aria-hidden>
        <div className={cn("h-full rounded-full", ratio >= 0.9 ? "bg-danger" : ratio >= 0.75 ? "bg-warning" : "bg-accent")} style={{ width: `${Math.max(2, pct)}%` }} />
      </div>
      {!side && (canExplain || canCompact) ? (
        <div className="mt-3 flex flex-col gap-1.5">
          {canExplain ? (
            <Button size="sm" onClick={() => void say("/context")}>
              Show what is using it
            </Button>
          ) : null}
          {canCompact ? (
            <Button size="sm" onClick={() => void say("/compact")}>
              Compact now
            </Button>
          ) : null}
          <p className="text-2xs text-fg-subtle">
            {canCompact ? "Compacting replaces the conversation so far with a summary, which frees room and loses detail. " : ""}
            {running ? "The chat is working: this waits for the turn to end." : "The answer appears in the chat."}
          </p>
        </div>
      ) : null}
    </Popover>
  );
}
