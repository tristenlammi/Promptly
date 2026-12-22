import { CircleCheck, CirclePause, Target } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/cn";
import type { Item } from "@/protocol";

type GoalKind = Extract<Item["kind"], { type: "goal" }>;

/** What a piece of goal news says, in a few words. */
export function goalHeadline(k: GoalKind): string {
  switch (k.state) {
    case "set":
      return "Goal set";
    case "not_yet":
      return k.round ? `Goal check ${k.round}: not met yet` : "Goal check: not met yet";
    case "met":
      return k.round && k.round > 1 ? `Goal met, at check ${k.round}` : "Goal met";
    case "paused":
      return "Goal paused";
    case "cleared":
      return "Goal cleared";
  }
}

/**
 * News of the thread's goal: set, checked and found not met (with the checker's reason,
 * folded away), met, paused or cleared. A quiet row, except where the goal ends.
 */
export function GoalNote({ item }: { item: Item }) {
  const k = item.kind as GoalKind;
  const [open, setOpen] = useState(false);
  const Icon = k.state === "met" ? CircleCheck : k.state === "paused" ? CirclePause : Target;
  const more = k.state === "set" || k.state === "cleared" ? null : (k.detail ?? null);
  const tone =
    k.state === "met" ? "text-success-text" : k.state === "paused" ? "text-warning-text" : "text-fg-muted";
  return (
    <div className="text-xs" role="note" data-goal-state={k.state}>
      <div className="flex min-w-0 items-baseline gap-2">
        <Icon className={cn("size-3.5 shrink-0 translate-y-[2px]", tone)} aria-hidden />
        <span className={cn("shrink-0 font-medium", tone)}>{goalHeadline(k)}</span>
        {k.state === "set" || k.state === "cleared" || k.state === "met" ? (
          <span className="min-w-0 flex-1 truncate text-fg-subtle" title={k.condition}>
            {k.condition}
          </span>
        ) : more ? (
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-fg-subtle hover:text-fg-muted"
            aria-expanded={open}
            title={open ? "Show less" : "Show the whole reason"}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "Hide the reason" : more}
          </button>
        ) : null}
      </div>
      {open && more ? <p className="ml-[22px] mt-1 whitespace-pre-wrap break-words text-fg-muted">{more}</p> : null}
    </div>
  );
}
