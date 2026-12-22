import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { ThemedToken } from "shiki";
import { codeLineHeight, tokenize, useCodeFontSize } from "@/components/ui";
import { cn } from "@/lib/cn";

/**
 * Above this many characters a file is shown as plain text: the shared highlighter refuses
 * larger input (it tokenises the whole text, which blocks the page for too long), and the
 * viewer stays fast either way because only the lines on screen are drawn.
 */
export const HIGHLIGHT_MAX_CHARS = 200_000;

export interface FindMatch {
  /** 1-based. */
  line: number;
  start: number;
  end: number;
}

interface Props {
  lines: string[];
  language: string;
  wrap: boolean;
  matches: FindMatch[];
  /** Index into `matches` of the one to show, or -1. */
  current: number;
  /** Scroll to this line and mark it; a new `nonce` repeats it. */
  target: { line: number; nonce: number } | null;
  text: string;
  className?: string;
}

/** Splits text into lines the way the viewer counts them (a closing newline does not add one). */
export function splitLines(text: string): string[] {
  const lines = text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * Read-only code: line numbers, highlighting (up to {@link HIGHLIGHT_MAX_CHARS}), only the
 * visible lines in the DOM, find matches marked, one target line marked.
 */
export function TextView({ lines, language, wrap, matches, current, target, text, className }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [tokens, setTokens] = useState<ThemedToken[][] | null>(null);

  useEffect(() => {
    if (text.length > HIGHLIGHT_MAX_CHARS) return;
    let cancelled = false;
    void tokenize(text, language).then((t) => {
      if (!cancelled) setTokens(t);
    });
    return () => {
      cancelled = true;
    };
  }, [text, language]);
  const shownTokens = text.length > HIGHLIGHT_MAX_CHARS ? null : tokens;

  // The line height follows the code font size (Settings → Appearance), the editor's too.
  const fontSize = useCodeFontSize();
  const lineHeight = codeLineHeight(fontSize);
  const virt = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => lineHeight,
    overscan: 20,
  });
  // Rows measured at the old size are forgotten when the size changes.
  useEffect(() => {
    virt.measure();
    // `virt` is stable for the component's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineHeight]);

  const byLine = useMemo(() => {
    const m = new Map<number, { start: number; end: number; current: boolean }[]>();
    matches.forEach((x, i) => {
      const l = m.get(x.line);
      const r = { start: x.start, end: x.end, current: i === current };
      if (l) l.push(r);
      else m.set(x.line, [r]);
    });
    return m;
  }, [matches, current]);

  const currentLine = matches[current]?.line;
  useEffect(() => {
    if (currentLine !== undefined) virt.scrollToIndex(currentLine - 1, { align: "center" });
    // `virt` is stable for the component's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentLine, current]);

  const targetNonce = target?.nonce;
  const targetLine = target?.line;
  useEffect(() => {
    if (targetLine !== undefined) virt.scrollToIndex(Math.max(0, Math.min(lines.length - 1, targetLine - 1)), { align: "center" });
    // Only a new request scrolls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetNonce, lines.length > 0]);

  const digits = String(lines.length).length;
  const gutter = `${digits + 1.5}ch`;

  return (
    <div
      ref={scroller}
      className={cn("relative h-full overflow-auto bg-canvas font-mono outline-none [font-variant-ligatures:none]", className)}
      style={{ fontSize }}
      tabIndex={0}
      aria-label="File contents"
      role="region"
    >
      <div style={{ height: virt.getTotalSize(), position: "relative", minWidth: "100%", width: wrap ? "100%" : "max-content" }}>
        {virt.getVirtualItems().map((v) => {
          const line = lines[v.index] ?? "";
          const n = v.index + 1;
          const hit = target?.line === n;
          return (
            <div
              key={v.key}
              data-index={v.index}
              data-line={n}
              ref={wrap ? virt.measureElement : undefined}
              className={cn("absolute left-0 top-0 flex min-w-full", wrap ? "w-full" : "w-max", hit && "bg-accent-soft")}
              style={{ transform: `translateY(${v.start}px)`, minHeight: lineHeight, lineHeight: `${lineHeight}px`, ...(wrap ? null : { height: lineHeight }) }}
            >
              <span
                aria-hidden
                className={cn("sticky left-0 z-10 shrink-0 select-none pr-3 text-right text-fg-subtle/70", hit ? "bg-accent-soft" : "bg-canvas")}
                style={{ width: gutter }}
              >
                {n}
              </span>
              <span className={cn("min-w-0 flex-1 pr-4", wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre")}>
                {renderLine(line, shownTokens?.[v.index], byLine.get(n))}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function tokenSpan(key: number, content: string, style: CSSProperties | undefined): ReactNode {
  return style ? (
    <span key={key} className="shiki" style={style}>
      {content}
    </span>
  ) : (
    <span key={key}>{content}</span>
  );
}

function renderLine(line: string, tokens: ThemedToken[] | undefined, ranges: { start: number; end: number; current: boolean }[] | undefined): ReactNode {
  const usable = tokens && tokens.map((t) => t.content).join("") === line;
  const toks: { content: string; style?: CSSProperties }[] = usable
    ? tokens.map((t) => ({ content: t.content, style: t.htmlStyle as CSSProperties | undefined }))
    : [{ content: line }];
  if (!ranges || ranges.length === 0) return toks.map((t, i) => tokenSpan(i, t.content, t.style));
  const out: ReactNode[] = [];
  let pos = 0;
  let k = 0;
  for (const t of toks) {
    const len = t.content.length;
    let cur = 0;
    for (const r of ranges) {
      const a = Math.max(r.start - pos, cur);
      const b = Math.min(r.end - pos, len);
      if (b <= a) continue;
      if (a > cur) out.push(tokenSpan(k++, t.content.slice(cur, a), t.style));
      out.push(
        <mark key={k++} data-current={r.current || undefined} className={cn("rounded-xs text-inherit", r.current ? "bg-warning/60" : "bg-warning-soft")}>
          {tokenSpan(0, t.content.slice(a, b), t.style)}
        </mark>,
      );
      cur = b;
    }
    if (cur < len) out.push(tokenSpan(k++, t.content.slice(cur), t.style));
    pos += len;
  }
  return out;
}
