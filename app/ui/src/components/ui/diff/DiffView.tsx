import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { cn } from "@/lib/cn";
import { codeSizeVars, useCodeFontSize } from "../code/fontSize";
import { colourPatch, parseCached, rowTokens, type FileColours } from "./colours";
import { GapLine, MetaLine, SplitLine, UnifiedLine } from "./DiffRows";
import { useDiffLayoutPreference, type DiffLayout } from "./layout";
import { buildRows, expandGap, pairRows, type GapExpansion } from "./rows";

export interface DiffViewProps {
  /** A unified diff of one file (`FileDiff.patch`), git's file header and all. */
  patch: string;
  /** The file's path: gives the syntax colours. Without it the text is plain. */
  path?: string | null;
  /**
   * One column or side by side. Default `"auto"`: the layout chosen in Settings → Appearance,
   * but side by side only where there is room for two sides (`SPLIT_MIN_WIDTH`), else one column.
   */
  layout?: DiffLayout | "auto";
  /** Wrap long lines (default) or scroll sideways. Side by side always wraps. */
  wrap?: boolean;
  /** Taller than this scrolls (CSS length). Default none. */
  maxHeight?: string;
  className?: string;
}

/** The narrowest a diff can be and still show two sides (CSS pixels). */
export const SPLIT_MIN_WIDTH = 640;

/** The width of an element, followed as it changes. 0 until it is measured. */
function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/**
 * One file's diff, drawn like everywhere else in the app (the Changes panel uses the same rows):
 * line numbers, added and removed lines tinted, changed words marked, syntax colours when the
 * path is known, long unchanged stretches folded (click to open), the code font size from
 * Settings → Appearance. Not virtualised: for diffs shown inline (timeline, approvals, Git panel).
 */
export const DiffView = memo(function DiffView({ patch, path, layout = "auto", wrap = true, maxHeight, className }: DiffViewProps) {
  const size = useCodeFontSize();
  const preferred = useDiffLayoutPreference();
  const root = useRef<HTMLDivElement>(null);
  const width = useElementWidth(root);
  // Not measured yet (width 0) follows the preference, as the Changes panel does.
  const shown: DiffLayout = layout === "auto" ? (preferred === "split" && (width === 0 || width >= SPLIT_MIN_WIDTH) ? "split" : "unified") : layout;
  const lines = useMemo(() => parseCached(patch), [patch]);
  const [expanded, setExpanded] = useState<Record<string, GapExpansion>>({});
  const [expandedFor, setExpandedFor] = useState(patch);
  if (expandedFor !== patch) {
    setExpandedFor(patch);
    setExpanded({});
  }
  const rows = useMemo(() => buildRows(lines, { fileLines: null, canExpand: false, expanded }), [lines, expanded]);
  const split = useMemo(() => (shown === "split" ? pairRows(rows) : null), [shown, rows]);

  const [colours, setColours] = useState<FileColours | undefined>(undefined);
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void colourPatch(path, patch).then((c) => {
        if (!cancelled) setColours(c);
      });
    }, 60);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [path, patch]);
  const c = colours?.patch === patch ? colours : undefined;

  let maxNo = 0;
  for (const r of rows) if (r.type === "line") maxNo = Math.max(maxNo, r.oldNo ?? 0, r.newNo ?? 0);
  const digits = Math.max(2, String(maxNo).length);
  const numWidth = `calc(${digits}ch + 12px)`;
  const gutterWidth = split ? numWidth : `calc(${digits * 2}ch + 24px + 16px)`;
  const open = (key: string, dir: "up" | "down" | "all") => setExpanded((s) => expandGap(s, key, dir));

  return (
    <div
      ref={root}
      className={cn("overflow-auto", className)}
      style={{ maxHeight, ...codeSizeVars(size) }}
      data-diff-layout={split ? "split" : "unified"}
    >
      <div className={cn(!split && !wrap && "w-max min-w-full")}>
        {split
          ? split.map((r, i) =>
              r.type === "pair" ? (
                <SplitLine key={i} row={r} tokensFor={(x) => rowTokens(x, c, null)} numWidth={numWidth} />
              ) : r.row.type === "gap" ? (
                <GapLine key={i} row={r.row} gutterWidth={gutterWidth} busy={false} unavailable={null} onExpand={(d) => open(r.row.type === "gap" ? r.row.key : "", d)} />
              ) : (
                <MetaLine key={i} row={r.row} />
              ),
            )
          : rows.map((r, i) =>
              r.type === "line" ? (
                <UnifiedLine key={r.id} row={r} tokens={rowTokens(r, c, null)} numWidth={numWidth} wrap={wrap} />
              ) : r.type === "gap" ? (
                <GapLine key={`g${r.key}`} row={r} gutterWidth={gutterWidth} busy={false} unavailable={null} onExpand={(d) => open(r.key, d)} />
              ) : (
                <MetaLine key={`m${i}`} row={r} />
              ),
            )}
      </div>
    </div>
  );
});
