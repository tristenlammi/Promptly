import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** A setting: label and a plain line on the left, its control on the right. Those that follow each
 *  other lie on one card (`.set-row` in `styles/parts.css`), as in the settings of the Promptly side. */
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
    <div className={cn("set-row flex gap-x-4 gap-y-2", stack ? "flex-col" : "flex-wrap items-center")}>
      <div className="min-w-[14rem] flex-1">
        <label htmlFor={htmlFor} className="block text-sm text-fg">
          {label}
        </label>
        {hint ? <div className="mt-0.5 text-xs text-fg-muted">{hint}</div> : null}
      </div>
      {children ? <div className={cn("shrink-0", stack && "w-full")}>{children}</div> : null}
    </div>
  );
}

/** A part of a longer section. */
export function Heading({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="mb-2 mt-7 px-1 text-sm font-semibold text-fg-muted">
      {children}
    </h2>
  );
}

export function SectionTitle({ title, intro, action }: { title: string; intro?: ReactNode; action?: ReactNode }) {
  return (
    <header className="mb-4 px-1">
      <div className="flex items-center gap-2">
        <h1 className="flex-1 text-lg font-semibold text-fg">{title}</h1>
        {action}
      </div>
      {intro ? <div className="mt-1 text-sm text-fg-muted">{intro}</div> : null}
    </header>
  );
}
