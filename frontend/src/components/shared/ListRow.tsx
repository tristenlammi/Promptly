import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { cn } from "@/utils/cn";

import { Count } from "./Count";

/**
 * One thing in a list: a face, icon or mark, its name, a second line, and
 * something short at the end.
 *
 *   <ListRow leading={<Mark icon={Car} />} title="BP Newstead" subtitle="Getting around"
 *            trailing="$71.30" onClick={open} />
 *
 * to         a page it opens (a real link: middle click, long press).
 * onClick    or something it does.
 * selected   the one that is open beside the list: grey.
 * unread     heavier, with an orange dot; a number shows the number.
 * trailing   only to look at: a time, an amount.
 * action     buttons at the end, beside the row and never inside it.
 *
 * On its own a row has round corners; in a ``List`` it runs to the edges.
 */
export interface ListRowProps {
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  action?: ReactNode;
  onClick?: () => void;
  to?: string;
  className?: string;
  selected?: boolean;
  unread?: boolean | number;
  disabled?: boolean;
}

export function ListRow({ leading, title, subtitle, trailing, action, onClick, to, className, selected, unread, disabled }: ListRowProps) {
  const body = (
    <>
      {leading && <span className="flex shrink-0 items-center text-[var(--text-muted)]">{leading}</span>}
      <span className="min-w-0 flex-1">
        <span className="ui-row-title block truncate">{title}</span>
        {subtitle && <span className="ui-row-second block truncate">{subtitle}</span>}
      </span>
      {(trailing || !!unread) && (
        <span className="ui-row-right">
          {trailing}
          {!!unread && (
            <>
              <Count n={unread} />
              <span className="sr-only">{unread === true ? "New" : `${unread} new`}</span>
            </>
          )}
        </span>
      )}
    </>
  );
  const own = {
    className: cn("ui-row", className),
    "data-two": subtitle ? "" : undefined,
    "data-unread": unread ? "" : undefined,
    // With buttons beside it, the grey lies under both.
    "data-selected": selected && !action ? "" : undefined,
    "aria-current": selected ? ("true" as const) : undefined,
  };
  const row = to ? (
    <Link to={to} {...own} onClick={onClick}>
      {body}
    </Link>
  ) : onClick ? (
    <button type="button" onClick={onClick} disabled={disabled} {...own}>
      {body}
    </button>
  ) : (
    <div {...own}>{body}</div>
  );
  if (!action) return row;
  return (
    <div className="ui-rowbox" data-selected={selected ? "" : undefined}>
      {row}
      <div className="flex shrink-0 items-center gap-1 pr-2">{action}</div>
    </div>
  );
}

/** Rows in a card, with a thin line between each two. */
export function List({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div className={cn("ui-list", className)} role={label ? "group" : undefined} aria-label={label}>
      {children}
    </div>
  );
}
