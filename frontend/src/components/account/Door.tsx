import type { ReactNode } from "react";

import { cn } from "@/utils/cn";

/** The pages before you are in: signing in, a new password, the second step, setting up. One card, Promptly's own mark. */
export function Door({ title, say, wide, children, ...rest }: { title: ReactNode; say?: ReactNode; wide?: boolean; children: ReactNode; [data: `data-${string}`]: string | number | undefined }) {
  return (
    <div className="flex min-h-[100dvh] items-start justify-center bg-[var(--bg)] px-4 py-6 text-[var(--text)] sm:items-center sm:py-10">
      <div {...rest} className={cn("ui-card w-full !p-5 sm:!p-8", wide ? "max-w-xl" : "max-w-md")}>
        <div className="mb-6 flex items-center gap-3">
          <img src="/promptly-icon.svg" alt="" className="h-11 w-11 shrink-0 rounded-[12px]" />
          <div className="min-w-0">
            <h1 className="text-[length:var(--t-title)] font-semibold leading-tight">{title}</h1>
            {say && <p className="ui-small mt-0.5">{say}</p>}
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Something went wrong, or is worth knowing, between the fields. */
export function DoorNote({ tone = "danger", children }: { tone?: "danger" | "success" | "quiet"; children: ReactNode }) {
  return (
    <p
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "rounded-[var(--r-btn)] px-3 py-2.5 text-[length:var(--t-small)]",
        tone === "danger" ? "bg-[var(--danger-bg)] text-[var(--danger-ink)]" : tone === "success" ? "bg-[var(--success-bg)] text-[var(--success-ink)]" : "bg-[var(--well)] text-[var(--text-muted)]",
      )}
    >
      {children}
    </p>
  );
}
