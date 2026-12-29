// A page beside the list: Check-up, Family, Settings and everything under them.
import { ArrowLeft, ChevronRight } from "lucide-react";
import type { ComponentType, ReactNode } from "react";

import { IconButton, useVault } from "./kit";

export function Page({ title, sub, parent, action, wide, children, testId }: { title: string; sub?: ReactNode; /** Where Back goes: this page is part of another. */ parent?: string; action?: ReactNode; wide?: boolean; children: ReactNode; testId?: string }) {
  const { up, look } = useVault();
  // The wallet has no tabs, so every page there has a way back.
  const back = parent ?? (look.layout === "wallet" ? "all" : undefined);
  return (
    <div className="pw-page promptly-scroll" data-testid={testId}>
      <div className="pw-col" data-wide={wide || undefined}>
        <header className="grid gap-1.5">
          <div className="flex min-h-11 items-center gap-2">
            {back && <span className="-ml-2"><IconButton label="Back" onClick={() => up(back)}><ArrowLeft className="h-5 w-5" /></IconButton></span>}
            <h1 className="pw-h min-w-0 flex-1">{title}</h1>
            {action}
          </div>
          {sub && <p className="text-[var(--text-muted)]">{sub}</p>}
        </header>
        {children}
      </div>
    </div>
  );
}

/** A line that leads somewhere. */
export function GoRow({ icon: Icon, title, detail, value, onClick, testId }: { icon?: ComponentType<{ className?: string }>; title: string; detail?: ReactNode; value?: ReactNode; onClick: () => void; testId?: string }) {
  return (
    <button type="button" className="ui-row" data-two={detail ? "" : undefined} data-testid={testId} onClick={onClick}>
      {Icon && <Icon className="h-[19px] w-[19px] shrink-0 text-[var(--text-muted)]" />}
      <span className="min-w-0 flex-1">
        <span className="ui-row-title block">{title}</span>
        {detail && <span className="ui-row-second block">{detail}</span>}
      </span>
      <span className="ui-row-right">{value}<ChevronRight className="h-4 w-4" /></span>
    </button>
  );
}

/** A line with something of its own at the end: a choice, a button. */
export function EndRow({ icon: Icon, title, detail, children }: { icon?: ComponentType<{ className?: string }>; title: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className="ui-row flex-wrap" data-two={detail ? "" : undefined}>
      {Icon && <Icon className="h-[19px] w-[19px] shrink-0 text-[var(--text-muted)]" />}
      <span className="min-w-[9rem] flex-1">
        <span className="ui-row-title block">{title}</span>
        {detail && <span className="ui-row-second block">{detail}</span>}
      </span>
      {children && <span className="flex shrink-0 items-center gap-1">{children}</span>}
    </div>
  );
}

export function Group({ title, hint, children }: { title?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section>
      {title && <h2 className="pw-h3">{title}</h2>}
      {children}
      {hint && <p className="ui-small px-1 pt-2">{hint}</p>}
    </section>
  );
}
