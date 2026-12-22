import { Target, X } from "lucide-react";
import { useState } from "react";
import { IconButton, toast } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Thread } from "@/protocol";

/** Whether the thread has a goal the agent is still held to. */
export function hasOpenGoal(thread: Thread | undefined): boolean {
  const s = thread?.goal?.state;
  return s === "set" || s === "not_yet" || s === "paused";
}

/**
 * Clears the thread's goal. The agent only takes the word for it between turns, and with a
 * goal set a turn does not end by itself, so a running turn is stopped first.
 */
export async function clearGoal(threadId: string, running: boolean): Promise<void> {
  try {
    if (running) await call("turns.interrupt", { thread_id: threadId });
    await call("turns.start", { thread_id: threadId, input: [{ type: "text", text: "/goal clear" }] });
  } catch (e) {
    toast.error("Couldn't clear the goal", { description: errorMessage(e) });
  }
}

/**
 * The thread's goal while there is one, above the message box: what it is, how the checks
 * are going, and a way to drop it.
 */
export function GoalStrip({ thread, running }: { thread: Thread; running: boolean }) {
  const [open, setOpen] = useState(false);
  const goal = thread.goal;
  if (!goal || !hasOpenGoal(thread)) return null;
  const paused = goal.state === "paused";
  const checks = goal.rounds === 1 ? "1 check" : `${goal.rounds} checks`;
  const status = paused
    ? `Paused after ${checks}`
    : goal.rounds === 0
      ? running
        ? "Working towards it"
        : "Set"
      : `Not met yet · ${checks}`;
  return (
    <div
      role="status"
      aria-label="Goal"
      data-goal-state={goal.state}
      className={cn(
        "mb-1.5 rounded-lg border px-2.5 py-1.5 text-xs",
        paused ? "border-warning-border bg-warning-soft" : "border-accent-border bg-accent-soft",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Target className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
        <span className="shrink-0 font-medium text-fg">Goal</span>
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left text-fg-muted hover:text-fg"
          title={open ? "Show less" : "Show the whole goal and the last check"}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {goal.condition}
        </button>
        <span className={cn("shrink-0", paused ? "text-warning-text" : "text-fg-subtle")}>{status}</span>
        <IconButton size="xs" label="Clear the goal" icon={<X />} onClick={() => void clearGoal(thread.id, running)} />
      </div>
      {open ? (
        <div className="mt-1.5 space-y-1 border-t border-border-subtle pt-1.5 text-fg-muted">
          <p className="whitespace-pre-wrap break-words">{goal.condition}</p>
          {goal.detail ? (
            <p className="whitespace-pre-wrap break-words text-fg-subtle">
              <span className="text-fg-muted">Last check: </span>
              {goal.detail}
            </p>
          ) : null}
          {paused ? <p className="text-warning-text">The goal is still set. Send a message to take it up again, or clear it.</p> : null}
        </div>
      ) : null}
    </div>
  );
}
