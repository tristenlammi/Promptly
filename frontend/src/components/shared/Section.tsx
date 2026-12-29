import type { ReactNode } from "react";

import { cn } from "@/utils/cn";

/** A part of a page with its name above it, and at most one small action beside the name. */
export function Section({ title, action, children, className, hint }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; hint?: ReactNode }) {
  return (
    <section className={cn("flex flex-col gap-2", className)}>
      {(title || action || hint) && (
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="min-w-0">
            {title && <h2 className="ui-heading truncate">{title}</h2>}
            {hint && <p className="ui-small">{hint}</p>}
          </div>
          {action && <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
