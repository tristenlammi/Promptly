import * as RP from "@radix-ui/react-popover";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface PopoverProps {
  /** One focusable element that opens it. */
  trigger: ReactNode;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  className?: string;
  /** Keep focus on the trigger when it opens (for a list driven from an input). */
  noAutoFocus?: boolean;
}

/** A floating panel anchored to its trigger: pickers, small forms, details. */
export function Popover({
  trigger,
  children,
  open,
  onOpenChange,
  side = "bottom",
  align = "start",
  className,
  noAutoFocus,
}: PopoverProps) {
  return (
    <RP.Root open={open} onOpenChange={onOpenChange}>
      <RP.Trigger asChild>{trigger}</RP.Trigger>
      <RP.Portal>
        <RP.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          onOpenAutoFocus={noAutoFocus ? (e) => e.preventDefault() : undefined}
          className={cn(
            "z-50 max-h-[var(--radix-popover-content-available-height)] overflow-auto rounded-lg border border-border",
            "bg-overlay p-2 text-sm text-fg shadow-lg animate-pop-in focus-visible:outline-none",
            className,
          )}
        >
          {children}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

export const PopoverClose = RP.Close;
export const PopoverAnchor = RP.Anchor;
