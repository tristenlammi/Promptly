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
      data-size={size}
      data-variant={variant}
      data-on={active && variant === "ghost" ? "" : undefined}
      className={cn("ui-ib touch-reach focus-ring", className)}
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
