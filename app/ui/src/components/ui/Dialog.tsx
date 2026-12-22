import * as RD from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { IconButton } from "./IconButton";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** A sentence under the title (also the accessible description). */
  description?: ReactNode;
  children?: ReactNode;
  /** Buttons, right-aligned at the bottom. */
  footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  /** Hide the × in the corner. Esc still closes. */
  hideClose?: boolean;
  className?: string;
}

const widths = { sm: "max-w-sm", md: "max-w-lg", lg: "max-w-2xl", xl: "max-w-4xl" };

/** A modal window. Focus is trapped inside and returns where it was on close. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = "md",
  hideClose,
  className,
}: DialogProps) {
  return (
    <RD.Root open={open} onOpenChange={onOpenChange}>
      <RD.Portal>
        <RD.Overlay className="fixed inset-0 z-40 bg-backdrop animate-fade-in" />
        <RD.Content
          className={cn(
            "fixed left-1/2 top-[12vh] z-50 flex max-h-[76vh] w-[calc(100vw-32px)] -translate-x-1/2 flex-col",
            "rounded-xl border border-border bg-overlay shadow-lg animate-pop-in focus-visible:outline-none",
            widths[size],
            className,
          )}
        >
          <div className="flex items-start gap-3 px-4 pb-2 pt-3.5">
            <div className="min-w-0 flex-1">
              <RD.Title className="text-md font-semibold text-fg">{title}</RD.Title>
              {description ? (
                <RD.Description className="mt-0.5 text-sm text-fg-muted">{description}</RD.Description>
              ) : (
                <RD.Description className="sr-only">{typeof title === "string" ? title : "Dialog"}</RD.Description>
              )}
            </div>
            {hideClose ? null : (
              <RD.Close asChild>
                <IconButton label="Close" icon={<X />} size="sm" noTooltip className="-mr-1" />
              </RD.Close>
            )}
          </div>
          {children ? <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">{children}</div> : null}
          {footer ? (
            <div className="flex items-center justify-end gap-2 border-t border-border-subtle px-4 py-3">{footer}</div>
          ) : null}
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}

export const DialogClose = RD.Close;
