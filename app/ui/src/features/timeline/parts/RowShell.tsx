import { Ban, ChevronRight, CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Spinner } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { ItemStatus } from "@/protocol";

export interface RowShellProps {
  icon: ReactNode;
  /** One line: what it is. */
  title: ReactNode;
  /** Quiet facts after the title: exit code, duration, counts. */
  meta?: ReactNode;
  status?: ItemStatus;
  open: boolean;
  /** Leave out for a row that has nothing to expand. */
  onToggle?: (() => void) | undefined;
  /** Copy and the like: shown on hover and on keyboard focus. */
  actions?: ReactNode;
  /** The expanded part (rendered only while open). */
  children?: ReactNode;
  /** Draws the title in the danger colour. */
  danger?: boolean;
  className?: string;
  /** Accessible name of the toggle, when the title is not plain words. */
  label?: string;
}

/**
 * A one-line row that expands: the shape shared by commands, tools, reads, searches and the
 * web. The header is a real button (Enter/Space toggle it); actions sit beside it, not in it.
 */
export function RowShell({ icon, title, meta, status, open, onToggle, actions, children, danger, className, label }: RowShellProps) {
  const running = status === "in_progress";
  const canToggle = !!onToggle && children !== undefined && children !== null && children !== false;
  const head = (
    <>
      <span className={cn("flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5", danger ? "text-danger-text" : "text-fg-subtle")}>
        {running ? <Spinner size="xs" label="In progress" /> : icon}
      </span>
      <span className={cn("min-w-0 flex-1 truncate text-left", danger ? "text-danger-text" : "text-fg-muted", running && "pp-shimmer-text")}>
        {title}
      </span>
      {status === "failed" && !danger ? <CircleAlert aria-label="Failed" className="size-3.5 shrink-0 text-danger-text" /> : null}
      {status === "cancelled" ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-fg-subtle">
          <Ban className="size-3" aria-hidden />
          Cancelled
        </span>
      ) : null}
      {meta ? <span className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-fg-subtle">{meta}</span> : null}
      {canToggle ? (
        <ChevronRight
          aria-hidden
          className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform duration-150", open && "rotate-90")}
        />
      ) : (
        <span className="size-3.5 shrink-0" aria-hidden />
      )}
    </>
  );
  return (
    <div className={cn("group/row min-w-0", className)}>
      <div className="relative flex min-w-0 items-center">
        {canToggle ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={label}
            onClick={onToggle}
            className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-sm transition-colors duration-100 hover:bg-hover focus-ring"
          >
            {head}
          </button>
        ) : (
          <div className="flex h-7 min-w-0 flex-1 items-center gap-2 px-1.5 text-sm">{head}</div>
        )}
        {actions ? <RowActions>{actions}</RowActions> : null}
      </div>
      {open && canToggle ? <div className="mt-1 mb-1.5 ml-[30px] min-w-0">{children}</div> : null}
    </div>
  );
}

/** Buttons that appear on hover or keyboard focus, floating over the end of a row. */
export function RowActions({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute right-7 top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded-md border border-border-subtle bg-overlay p-0.5 opacity-0 shadow-xs transition-opacity duration-100",
        "group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A bounded inset for expanded details. */
export function Inset({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("min-w-0 overflow-hidden rounded-md border border-border-subtle bg-subtle", className)}>{children}</div>;
}
