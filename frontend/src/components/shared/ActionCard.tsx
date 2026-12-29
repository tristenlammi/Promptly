import { Check, CircleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/utils/cn";

import { Button } from "./Button";
import { Card } from "./Card";

export type ActionState = "idle" | "ask" | "working" | "done" | "failed";

/**
 * Something Promptly offers, asks, does or did, said in one card: "Put it in
 * the calendar?", "Adding it…", "In your calendar" with Undo.
 *
 *   <ActionCard state="ask" icon={<CalendarPlus />} title="Booking opens Friday 9:00"
 *     detail="Put it in the calendar?"
 *     actions={[{ label: "Yes", onClick: yes, main: true }, { label: "No", onClick: no }]} />
 *
 * Keep the same card through its states, so it changes in place. Anything
 * sent to another person starts at "ask". When it is done, the actions are
 * Open and Undo. ``busy`` marks the one that was pressed.
 */
export function ActionCard({
  state = "idle",
  icon,
  title,
  detail,
  actions = [],
  className,
}: {
  state?: ActionState;
  icon?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  actions?: { label: string; onClick: () => void; main?: boolean; danger?: boolean; busy?: boolean; disabled?: boolean }[];
  className?: string;
}) {
  const sign =
    state === "working" ? (
      <span className="ui-spin" />
    ) : state === "done" ? (
      <Check className="h-[18px] w-[18px] text-[var(--success-ink)]" />
    ) : state === "failed" ? (
      <CircleAlert className="h-[18px] w-[18px] text-[var(--danger-ink)]" />
    ) : (
      icon
    );
  return (
    <Card padded={false} className={cn("ui-act motion-rise-in", className)}>
      {sign && (
        <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center text-[var(--text-muted)] [&>svg]:max-h-[20px] [&>svg]:max-w-[20px]">
          {sign}
        </span>
      )}
      <div className="ui-act-words" role={state === "failed" ? "alert" : "status"} aria-busy={state === "working" || undefined}>
        <div className="ui-row-title">{title}</div>
        {detail && <div className="ui-row-second">{detail}</div>}
      </div>
      {actions.length > 0 && (
        <div className="ui-act-end">
          {actions.map((a) => (
            <Button key={a.label} variant={a.danger ? "danger" : a.main ? "primary" : "secondary"} loading={a.busy} disabled={a.disabled || state === "working"} onClick={a.onClick}>
              {a.label}
            </Button>
          ))}
        </div>
      )}
    </Card>
  );
}
