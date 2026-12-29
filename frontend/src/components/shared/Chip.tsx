import type { ReactNode } from "react";

import { cn } from "@/utils/cn";

/**
 * A small word that filters or suggests: "Unread", "What's due?". With
 * ``onClick`` it is a button (``active`` = on); without, it is only a label.
 * For one of a few that belong together use ``Segmented``.
 */
export function Chip({ children, active, onClick, className, icon }: { children: ReactNode; active?: boolean; onClick?: () => void; className?: string; icon?: ReactNode }) {
  const own = { "data-on": active || undefined, className: cn("ui-chip", onClick && "ui-reach", className) };
  return onClick ? (
    <button type="button" aria-pressed={active} onClick={onClick} {...own}>
      {icon}
      {children}
    </button>
  ) : (
    <span {...own}>
      {icon}
      {children}
    </span>
  );
}
