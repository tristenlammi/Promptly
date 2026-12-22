import { Group, Panel, Separator, type GroupProps, type PanelProps } from "react-resizable-panels";
import { cn } from "@/lib/cn";

/**
 * Resizable panels (react-resizable-panels v4). Sizes: a number is pixels, a string without a
 * unit is a percentage ("30"), or give a unit ("240px", "20rem").
 *
 * ```tsx
 * <PanelGroup orientation="horizontal">
 *   <ResizablePanel id="list" defaultSize={260} minSize={180} />
 *   <PanelHandle />
 *   <ResizablePanel id="detail" />
 * </PanelGroup>
 * ```
 */
export function PanelGroup({ className, ...rest }: GroupProps) {
  return <Group className={cn("size-full", className)} {...rest} />;
}

export function ResizablePanel({ className, ...rest }: PanelProps) {
  return <Panel className={cn("min-h-0 min-w-0", className)} {...rest} />;
}

/**
 * The line between two panels: 1 px to see, a wider area to grab, focusable and moved by the
 * arrow keys.
 */
export function PanelHandle({ className, orientation = "vertical" }: { className?: string; orientation?: "vertical" | "horizontal" }) {
  // `orientation` is the line's direction: a vertical line between side-by-side panels.
  return (
    <Separator
      className={cn(
        "relative shrink-0 bg-border outline-none transition-colors",
        "hover:bg-accent-border data-[separator=hover]:bg-accent-border data-[separator=active]:bg-accent",
        "data-[separator=focus]:bg-accent focus-visible:bg-accent",
        orientation === "vertical" ? "w-px" : "h-px",
        className,
      )}
    />
  );
}

export type { PanelImperativeHandle, GroupImperativeHandle, Layout } from "react-resizable-panels";
