import * as RSA from "@radix-ui/react-scroll-area";
import type { ReactNode, Ref } from "react";
import { cn } from "@/lib/cn";

export interface ScrollAreaProps {
  children: ReactNode;
  className?: string;
  /** The scrolling element, for virtualisers and scroll-to-bottom. */
  viewportRef?: Ref<HTMLDivElement>;
  viewportClassName?: string;
  /** Also scroll sideways. */
  horizontal?: boolean;
}

/** A region with thin overlay scrollbars that look the same on every system. */
export function ScrollArea({ children, className, viewportRef, viewportClassName, horizontal }: ScrollAreaProps) {
  return (
    <RSA.Root type="hover" className={cn("relative overflow-hidden", className)}>
      <RSA.Viewport ref={viewportRef} className={cn("size-full rounded-[inherit]", viewportClassName)}>
        {children}
      </RSA.Viewport>
      <Bar orientation="vertical" />
      {horizontal ? <Bar orientation="horizontal" /> : null}
      <RSA.Corner />
    </RSA.Root>
  );
}

function Bar({ orientation }: { orientation: "vertical" | "horizontal" }) {
  return (
    <RSA.Scrollbar
      orientation={orientation}
      className={cn(
        "flex touch-none select-none p-[2px] transition-opacity",
        orientation === "vertical" ? "h-full w-2.5" : "h-2.5 flex-col",
      )}
    >
      <RSA.Thumb className="relative flex-1 rounded-full bg-[var(--scrollbar)] hover:bg-[var(--scrollbar-hover)]" />
    </RSA.Scrollbar>
  );
}
