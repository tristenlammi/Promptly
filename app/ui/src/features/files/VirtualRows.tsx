import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { cn } from "@/lib/cn";

export interface VirtualRowsProps<R> {
  rows: R[];
  /** Pixel height of every row. */
  rowHeight: number;
  /** The row the keyboard cursor is on (kept in view), or -1. */
  cursor: number;
  /** Draws one row. It gets its absolute slot from this component. */
  renderRow: (row: R, index: number) => ReactNode;
  rowKey: (row: R, index: number) => string;
  /** Prefix for row element ids, used by `aria-activedescendant`. */
  idPrefix: string;
  role: "tree" | "listbox";
  label: string;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  onFocus?: () => void;
  className?: string;
  scrollRef?: Ref<HTMLDivElement>;
}

/**
 * A long list that draws only the rows on screen. The container takes focus as a whole and the
 * cursor is a row index (`aria-activedescendant`), so arrow keys work however far you scroll.
 */
export function VirtualRows<R>({
  rows,
  rowHeight,
  cursor,
  renderRow,
  rowKey,
  idPrefix,
  role,
  label,
  onKeyDown,
  onFocus,
  className,
  scrollRef,
}: VirtualRowsProps<R>) {
  const parent = useRef<HTMLDivElement | null>(null);
  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parent.current,
    estimateSize: () => rowHeight,
    overscan: 10,
    getItemKey: (i) => {
      const r = rows[i];
      return r === undefined ? i : rowKey(r, i);
    },
  });

  useEffect(() => {
    if (cursor >= 0 && cursor < rows.length) virt.scrollToIndex(cursor, { align: "auto" });
    // `virt` is stable for the component's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursor]);

  return (
    <div
      ref={(el) => {
        parent.current = el;
        if (typeof scrollRef === "function") scrollRef(el);
        else if (scrollRef) (scrollRef as { current: HTMLDivElement | null }).current = el;
      }}
      role={role}
      aria-label={label}
      tabIndex={0}
      aria-activedescendant={cursor >= 0 ? `${idPrefix}-${cursor}` : undefined}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        if (e.target === e.currentTarget) onFocus?.();
      }}
      className={cn("relative min-h-0 overflow-y-auto overflow-x-hidden outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent-border", className)}
    >
      <div style={{ height: virt.getTotalSize(), position: "relative", width: "100%" }}>
        {virt.getVirtualItems().map((v) => {
          const row = rows[v.index];
          if (row === undefined) return null;
          return (
            <div
              key={v.key}
              role="none"
              style={{ position: "absolute", top: 0, left: 0, width: "100%", height: rowHeight, transform: `translateY(${v.start}px)` }}
            >
              {renderRow(row, v.index)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
