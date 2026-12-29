import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cn } from "@/utils/cn";

/**
 * THE button. Words, with an icon in front if it helps.
 *
 *   <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={add}>New event</Button>
 *
 * variant   "primary"   the page's one main action (orange). One per screen.
 *           "secondary" everything else (plain grey). The default.
 *           "ghost"     quiet: Cancel, or a word in a row of icons.
 *           "danger"    only where it really deletes, in the dialog that asks.
 * size      leave it out. "sm" inside a row or a card; "lg" for the one button
 *           of a whole screen.
 * loading   shows it is working and can't be pressed twice.
 * block     as wide as what it is in.
 *
 * 34 px high with a mouse and 44 with a finger. A class from outside wins.
 */
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  loading?: boolean;
  block?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", leftIcon, rightIcon, loading, block, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-variant={variant}
      data-size={size}
      data-block={block || undefined}
      className={cn("ui-btn", size === "sm" && "ui-reach", className)}
      {...rest}
    >
      {loading ? <span aria-hidden className="ui-spin" /> : leftIcon}
      {children}
      {!loading && rightIcon}
    </button>
  );
});
