import { ArrowLeft } from "lucide-react";
import { useContext, type ReactNode } from "react";

import { BoardButton, useHasBoardButton } from "@/components/frame/BoardButton";
import { IconButton } from "@/components/shared/IconButton";
import { BackContext } from "@/components/shared/PageHeader";
import { useIsMobile } from "@/hooks/useIsMobile";
import { VoicePill } from "@/rtc/ui/VoicePill";
import { useInFrame } from "@/components/frame/dockState";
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
  const framed = useInFrame();
  // On a phone, over a list: back to the list. Elsewhere to the board.
  const back = useContext(BackContext);
  const toBoard = useHasBoardButton() && !back;
  return (
    <>
      {/* Calls: on a phone, the "you're in voice" bar above every page (in the frame it is there already). */}
      {phone && !framed && <VoicePill />}
      <header className={cn("ui-head pl-safe pr-safe", className)}>
        <div className="ui-head-line" data-back={back || toBoard ? "" : undefined}>
          {toBoard && <BoardButton />}
          {back && <IconButton label="Back" icon={ArrowLeft} onClick={back} />}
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
