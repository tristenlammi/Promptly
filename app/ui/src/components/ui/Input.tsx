import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/cn";

export const fieldClasses =
  "w-full rounded-md border border-border bg-surface text-fg placeholder:text-fg-subtle " +
  "transition-colors duration-100 hover:border-border-strong focus-visible:outline-none " +
  "focus-visible:border-accent-border focus-visible:ring-2 focus-visible:ring-accent-soft " +
  "disabled:cursor-not-allowed disabled:opacity-60 aria-[invalid=true]:border-danger-border";

export interface InputProps extends Omit<ComponentProps<"input">, "size"> {
  size?: "sm" | "md";
  /** An icon or text inside, at the start. */
  leading?: ReactNode;
  /** Something inside, at the end (a clear button, a Kbd). */
  trailing?: ReactNode;
  invalid?: boolean;
}

/** A one-line text field. Pair with a <label> or give it `aria-label`. */
export function Input({ size = "md", leading, trailing, invalid, className, ...rest }: InputProps) {
  const h = size === "sm" ? "h-6 text-xs" : "h-7 text-sm";
  if (!leading && !trailing) {
    return <input aria-invalid={invalid || undefined} className={cn(fieldClasses, h, "px-2", className)} {...rest} />;
  }
  return (
    <div className={cn("relative flex items-center", className)}>
      {leading ? (
        <span className="pointer-events-none absolute left-2 flex text-fg-subtle [&_svg]:size-3.5">{leading}</span>
      ) : null}
      <input
        aria-invalid={invalid || undefined}
        className={cn(fieldClasses, h, leading ? "pl-7" : "pl-2", trailing ? "pr-8" : "pr-2")}
        {...rest}
      />
      {trailing ? <span className="absolute right-1.5 flex items-center">{trailing}</span> : null}
    </div>
  );
}

/** A label above a field, with an optional hint or error below. */
export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-fg-muted">
        {label}
      </label>
      {children}
      {error ? (
        <p className="text-xs text-danger-text">{error}</p>
      ) : hint ? (
        <p className="text-xs text-fg-subtle">{hint}</p>
      ) : null}
    </div>
  );
}
