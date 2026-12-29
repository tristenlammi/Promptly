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
            "fixed left-1/2 top-1/2 z-50 flex max-h-[min(86vh,860px)] w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden",
            "rounded-dlg border border-border bg-overlay shadow-lg animate-dialog focus-visible:outline-none",
            widths[size],
            className,
          )}
        >
          <div className="flex items-start gap-3 pb-1.5 pl-5 pr-3 pt-4">
            <div className="min-w-0 flex-1">
              <RD.Title className="text-lg font-semibold tracking-[-0.01em] text-fg [overflow-wrap:anywhere]">{title}</RD.Title>
              {description ? (
                <RD.Description className="mt-1 text-base text-fg-muted">{description}</RD.Description>
              ) : (
                <RD.Description className="sr-only">{typeof title === "string" ? title : "Dialog"}</RD.Description>
              )}
            </div>
            {hideClose ? null : (
              <RD.Close asChild>
                <IconButton label="Close" icon={<X />} noTooltip />
              </RD.Close>
            )}
          </div>
          {children ? <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-2">{children}</div> : null}
          {footer ? (
            <div className="flex items-center justify-end gap-2 px-5 pb-[18px] pt-3">{footer}</div>
          ) : null}
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}

export const DialogClose = RD.Close;
