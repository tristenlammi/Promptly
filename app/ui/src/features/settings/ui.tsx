import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** A setting: label and a plain line on the left, its control on the right. */
export function Row({
  label,
  hint,
  children,
  htmlFor,
  stack,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
  htmlFor?: string;
  /** Put the control under the text (wide controls). */
  stack?: boolean;
}) {
  return (
    <div className={cn("flex gap-x-4 gap-y-2 border-b border-border-subtle py-3", stack ? "flex-col" : "flex-wrap items-center")}>
      <div className="min-w-[14rem] flex-1">
        <label htmlFor={htmlFor} className="block text-sm text-fg">
          {label}
        </label>
        {hint ? <div className="mt-0.5 text-xs text-fg-subtle">{hint}</div> : null}
      </div>
      {children ? <div className={cn("shrink-0", stack && "w-full")}>{children}</div> : null}
    </div>
  );
}

/** A part of a longer section. */
export function Heading({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="mb-1 mt-8 text-base font-semibold text-fg">
      {children}
    </h2>
  );
}

export function SectionTitle({ title, intro, action }: { title: string; intro?: ReactNode; action?: ReactNode }) {
  return (
    <header className="mb-3">
      <div className="flex items-center gap-2">
        <h1 className="flex-1 text-lg font-semibold text-fg">{title}</h1>
        {action}
      </div>
      {intro ? <div className="mt-1 text-sm text-fg-muted">{intro}</div> : null}
    </header>
  );
}
