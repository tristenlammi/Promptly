import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/cn";

/** A field's look (`styles/parts.css`): sunk into what it is on, with a grey line while it is written in. */
export const fieldClasses = "ui-field";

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
  if (!leading && !trailing) {
    return <input aria-invalid={invalid || undefined} data-size={size} className={cn(fieldClasses, className)} {...rest} />;
  }
  return (
    <div className={cn("relative flex items-center", className)}>
      {leading ? (
        <span className="pointer-events-none absolute left-2.5 flex text-fg-muted [&_svg]:size-4">{leading}</span>
      ) : null}
      <input
        aria-invalid={invalid || undefined}
        data-size={size}
        className={cn(fieldClasses, leading && "pl-[34px]", trailing && "pr-9")}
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
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={htmlFor} className="text-sm font-medium text-fg">
        {label}
      </label>
      {children}
      {error ? (
        <p className="text-xs text-danger-text">{error}</p>
      ) : hint ? (
        <p className="text-xs text-fg-muted">{hint}</p>
      ) : null}
    </div>
  );
}
