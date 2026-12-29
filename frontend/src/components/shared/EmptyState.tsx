import type { ReactNode } from "react";

import { cn } from "@/utils/cn";

/**
 * THE empty state (UI plan A11): what every app shows when a list, folder,
 * search or page has nothing in it. One look across the suite; the item
 * kit's ``EmptyState`` (``@/items/ui``) draws this same component.
 *
 *   <EmptyState
 *     icon={<Images className="h-5 w-5" />}
 *     title="No photos yet"
 *     description="Photos you add or back up from your phone show up here."
 *     action={<Button variant="primary" onClick={upload}>Add photos</Button>}
 *     secondaryAction={<Button variant="ghost" onClick={setup}>Set up phone backup</Button>}
 *   />
 *
 * Props
 *   icon             a small icon (20px reads best), shown in a soft circle.
 *   title            one short line: what's missing, in plain words.
 *   description      optional sentence on what will appear here or what to do.
 *   action           the main next step (one primary button).
 *   secondaryAction  a quieter second step; sits beside the first.
 *   compact          a smaller version for side panels, cards, popovers and
 *                    "no results" inside a list.
 *   className        extra classes on the wrapper (margins, min-height).
 *
 * Writing: say what will show up here, not that something failed. One
 * action is best; two at most. For errors use ``Callout`` / an error state
 * with Retry instead.
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  secondaryAction,
  compact = false,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  secondaryAction?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div data-compact={compact || undefined} className={cn("ui-empty", className)}>
      {icon && (
        <div aria-hidden className="ui-empty-icon">
          {icon}
        </div>
      )}
      <h2 className="ui-empty-title">{title}</h2>
      {description && <p className={cn("ui-small text-balance", compact ? "max-w-xs" : "max-w-[340px]")}>{description}</p>}
      {(action || secondaryAction) && (
        <div className={cn("flex flex-wrap items-center justify-center gap-2", compact ? "mt-2" : "mt-3.5")}>
          {action}
          {secondaryAction}
        </div>
      )}
    </div>
  );
}
