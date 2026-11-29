import { useRef, useState } from "react";

import { cn } from "@/utils/cn";

import { clampWidth, keyWidth, PANEL_DEFAULT, PANEL_MIN } from "./panelWidth";

/**
 * The edge between the conversation and the right panel: drag it, use the
 * arrow keys on it, or double-click it to go back to the default width.
 * While dragging, ``onDragging`` is told, so the page can lay a sheet over
 * the preview (a frame would otherwise swallow the pointer).
 */
export function PanelResizer({
  width,
  total,
  onWidth,
  onDone,
  onDragging,
}: {
  width: number;
  /** How wide the whole row is now (the panel and the conversation). */
  total: () => number;
  onWidth: (w: number) => void;
  /** The drag or key press has ended: keep the width. */
  onDone: (w: number) => void;
  onDragging: (on: boolean) => void;
}) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const last = useRef(width);
  const [active, setActive] = useState(false);
  last.current = width;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Panel width: drag, or use the arrow keys. Double-click for the default."
      aria-valuemin={PANEL_MIN}
      aria-valuemax={Math.max(PANEL_MIN, total() - 420)}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      data-testid="panel-resizer"
      title="Drag to resize. Double-click for the default width."
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
        start.current = { x: e.clientX, w: width };
        setActive(true);
        onDragging(true);
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        // The panel is on the right: moving left makes it wider.
        onWidth(clampWidth(start.current.w - (e.clientX - start.current.x), total()));
      }}
      onPointerUp={(e) => {
        if (!start.current) return;
        (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
        start.current = null;
        setActive(false);
        onDragging(false);
        onDone(last.current);
      }}
      onPointerCancel={() => {
        start.current = null;
        setActive(false);
        onDragging(false);
        onDone(last.current);
      }}
      onDoubleClick={() => {
        const w = clampWidth(PANEL_DEFAULT, total());
        onWidth(w);
        onDone(w);
      }}
      onKeyDown={(e) => {
        const w = keyWidth(e.key, e.shiftKey, width, total());
        if (w === null) return;
        e.preventDefault();
        onWidth(w);
        onDone(w);
      }}
      className={cn(
        "group relative hidden w-1.5 shrink-0 cursor-col-resize touch-none select-none lg:block",
        "focus-visible:outline-none"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-[var(--border)] transition-colors group-hover:w-0.5 group-hover:bg-[#D97757] group-focus-visible:w-0.5 group-focus-visible:bg-[#D97757]",
          active && "w-0.5 bg-[#D97757]"
        )}
      />
    </div>
  );
}
