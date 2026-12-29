import type { ReactNode } from "react";

import { BoardButton, useHasBoardButton } from "@/components/frame/BoardButton";
import { useIsMobile } from "@/hooks/useIsMobile";
import { VoicePill } from "@/rtc/ui/VoicePill";
import { cn } from "@/utils/cn";

/**
 * The top of a page whose name can be changed in place, or that puts more than
 * buttons at its end. It looks like ``PageHeader``: use that one for anything new.
 */
export function TopNav({
  title,
  subtitle,
  actions,
  className,
}: {
  /** In the page's h1. Words are cut off when they don't fit; a node (a name
   *  to change, a tag) looks after itself. */
  title: ReactNode;
  /** A quiet line under it, on a computer: a state, not what the page is for. */
  subtitle?: string;
  actions?: ReactNode;
  className?: string;
}) {
  const phone = useIsMobile();
  const toBoard = useHasBoardButton();
  return (
    <>
      {/* Calls: on a phone, the "you're in voice" bar above every page. */}
      {phone && <VoicePill />}
      <header className={cn("ui-head pl-safe pr-safe", className)}>
        <div className="ui-head-line" data-back={toBoard ? "" : undefined}>
          {toBoard && <BoardButton />}
          <div className="min-w-0 flex-1">
            <h1 className={typeof title === "string" ? "ui-head-title" : "min-w-0 text-[length:var(--t-title)] font-semibold leading-tight"}>{title}</h1>
            {subtitle && !phone && <p className="ui-small truncate">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      </header>
    </>
  );
}
