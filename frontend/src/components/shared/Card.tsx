import type { KeyboardEvent, ReactNode } from "react";

import { cn } from "@/utils/cn";

/**
 * A sheet of its own on the page: white, a thin edge, no shadow. Not for
 * every group of things; space and a heading are often enough. For rows use
 * ``List``, on the board ``Tile``, for something that asks ``ActionCard``.
 */
export function Card({
  children,
  className,
  onClick,
  as: As = "div",
  padded = true,
  label,
}: {
  children: ReactNode;
  className?: string;
  /** The whole card does one thing. Buttons inside keep their own. */
  onClick?: () => void;
  as?: "div" | "section" | "article" | "li";
  padded?: boolean;
  label?: string;
}) {
  const press = onClick && {
    onClick,
    role: "button",
    tabIndex: 0,
    onKeyDown: (e: KeyboardEvent) => {
      // A key pressed on a button inside the card is that button's.
      if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      onClick();
    },
  };
  return (
    <As {...press} aria-label={label} data-go={onClick ? "" : undefined} className={cn("ui-card", padded && "p-4", className)}>
      {children}
    </As>
  );
}
