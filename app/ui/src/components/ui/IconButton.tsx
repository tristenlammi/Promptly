import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Tooltip } from "./Tooltip";

export interface IconButtonProps extends Omit<ComponentProps<"button">, "children"> {
  /** What it does, in words: the accessible name and the tooltip. Required. */
  label: string;
  icon: ReactNode;
  size?: "xs" | "sm" | "md";
  variant?: "ghost" | "secondary" | "primary";
  /** For toggles: draws it pressed and sets `aria-pressed`. */
  active?: boolean;
  /** A shortcut action id (see lib/keys) to show its chord in the tooltip. */
  shortcut?: string;
  /** Leave off the tooltip (the label still names it). */
  noTooltip?: boolean;
}

const sizes = {
  xs: "size-5 [&_svg]:size-3.5 rounded-sm",
  sm: "size-6 [&_svg]:size-4 rounded-md",
  md: "size-7 [&_svg]:size-4 rounded-md",
};

const variants = {
  ghost: "text-fg-muted hover:bg-hover hover:text-fg",
  secondary: "border border-border bg-surface text-fg-muted shadow-xs hover:text-fg hover:bg-subtle",
  primary: "bg-accent text-on-accent hover:bg-accent-hover",
};

/** A square button with only an icon. Always has a label (and a tooltip that shows it). */
export function IconButton({
  label,
  icon,
  size = "md",
  variant = "ghost",
  active,
  shortcut,
  noTooltip,
  className,
  type = "button",
  ...rest
}: IconButtonProps) {
  const button = (
    <button
      type={type}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "touch-reach relative inline-flex shrink-0 items-center justify-center transition-colors duration-100 focus-ring",
        "disabled:pointer-events-none disabled:opacity-40",
        sizes[size],
        variants[variant],
        active && variant === "ghost" && "bg-active text-fg",
        className,
      )}
      {...rest}
    >
      {icon}
    </button>
  );
  if (noTooltip) return button;
  return (
    <Tooltip content={label} shortcut={shortcut}>
      {button}
    </Tooltip>
  );
}
