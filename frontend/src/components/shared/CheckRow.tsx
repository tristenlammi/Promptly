import { useRef, type ReactNode } from "react";

import { cn } from "@/utils/cn";

/** The ring that fills and the tick that draws itself. On its own it only
 *  shows; ``CheckRow`` and ``CheckCircle`` can be pressed. */
export function Tick({ done, size = 22, colour }: { done: boolean; size?: number; colour?: string }) {
  // It hops when it is ticked while you look, not when a page of done things opens.
  const was = useRef(done);
  const pop = useRef(false);
  if (was.current !== done) {
    pop.current = done;
    was.current = done;
  }
  return (
    <span aria-hidden className="ui-tick" data-done={done || undefined} data-pop={(done && pop.current) || undefined} style={colour ? ({ "--tick": colour } as React.CSSProperties) : undefined}>
      <svg width={size} height={size} viewBox="0 0 22 22">
        <circle cx="11" cy="11" r="9.5" />
        <path d="M6.8 11.4l2.9 2.8 5.5-6" />
      </svg>
    </span>
  );
}

/** Only the circle, where the words beside it are not a row (a tile, a card). */
export function CheckCircle({ done, onChange, label, colour, disabled, size }: { done: boolean; onChange: (done: boolean) => void; label: string; colour?: string; disabled?: boolean; size?: number }) {
  return (
    <button type="button" role="checkbox" aria-checked={done} aria-label={label} disabled={disabled} onClick={() => onChange(!done)} className="ui-check-hit ui-reach relative shrink-0">
      <Tick done={done} size={size} colour={colour} />
    </button>
  );
}

/**
 * Something to tick off: a task, a thing to buy, a step. The ring fills, the
 * tick draws itself and a line goes through the words. Nothing asks "are you
 * sure": offer Undo in a toast where it matters.
 *
 *   <CheckRow done={t.done} onChange={(d) => tick(t, d)} title={t.title} detail="Home" onOpen={() => open(t)} />
 *
 * onOpen     the words open it and only the circle ticks. Without it the
 *            whole line ticks.
 * trailing   only to look at (a time). ``action`` is for buttons.
 * plain      a choice, not something done: no line through the words.
 */
export function CheckRow({
  done,
  onChange,
  title,
  detail,
  onOpen,
  trailing,
  action,
  colour,
  disabled,
  label,
  plain,
  className,
}: {
  done: boolean;
  onChange: (done: boolean) => void;
  title: ReactNode;
  detail?: ReactNode;
  onOpen?: () => void;
  trailing?: ReactNode;
  action?: ReactNode;
  colour?: string;
  disabled?: boolean;
  /** Its name for a screen reader, when ``title`` isn't plain text. */
  label?: string;
  plain?: boolean;
  className?: string;
}) {
  const words = (
    <span className="min-w-0 flex-1 py-1.5" data-words="">
      <span className="ui-row-title block [overflow-wrap:anywhere]">
        <span className="ui-strike" data-done={(done && !plain) || undefined}>
          {title}
        </span>
      </span>
      {detail && <span className="ui-row-second block">{detail}</span>}
    </span>
  );
  const name = label ?? (typeof title === "string" ? title : undefined);
  return (
    <div className={cn("ui-check", className)} data-done={(done && !plain) || undefined}>
      {onOpen ? (
        <>
          <button type="button" role="checkbox" aria-checked={done} aria-label={name ?? "Done"} disabled={disabled} onClick={() => onChange(!done)} className="ui-check-hit shrink-0">
            <Tick done={done} colour={colour} />
          </button>
          <button type="button" onClick={onOpen} className="ui-check-hit flex-1">
            {words}
          </button>
        </>
      ) : (
        <button type="button" role="checkbox" aria-checked={done} aria-label={label} disabled={disabled} onClick={() => onChange(!done)} className="ui-check-hit flex-1">
          <Tick done={done} colour={colour} />
          {words}
        </button>
      )}
      {trailing && <span className="ui-row-right pl-2">{trailing}</span>}
      {action && <span className="flex shrink-0 items-center gap-1 pl-1">{action}</span>}
    </div>
  );
}
