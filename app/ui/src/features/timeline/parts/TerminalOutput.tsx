import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { cn } from "@/lib/cn";
import { BG_CLASS, FG_CLASS, parseAnsi, tailLines } from "../model/ansi";

/** Lines drawn at most; the rest stays copyable. Keeps a huge log from stalling the page. */
export const MAX_OUTPUT_LINES = 2000;

/**
 * Output of a command or a tool: ANSI colours as token colours, in a bounded box that scrolls.
 * While it streams, the box follows the end unless the person scrolled up inside it.
 */
export const TerminalOutput = memo(function TerminalOutput({
  text,
  streaming,
  maxHeight = 320,
  className,
}: {
  text: string;
  streaming?: boolean;
  maxHeight?: number;
  className?: string;
}) {
  const { spans, hidden } = useMemo(() => {
    const tail = tailLines(text, MAX_OUTPUT_LINES);
    return { spans: parseAnsi(tail.text.replace(/\n$/, "")), hidden: tail.hidden };
  }, [text]);
  const box = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && streaming && pinned.current) el.scrollTop = el.scrollHeight;
  }, [spans, streaming]);

  return (
    <pre
      ref={box}
      tabIndex={0}
      aria-label="Output"
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
      }}
      className={cn(
        "overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-xs leading-[1.55] text-fg focus-ring",
        className,
      )}
      style={{ maxHeight }}
    >
      {hidden > 0 ? (
        <span className="mb-1 block text-fg-subtle italic">
          {hidden.toLocaleString()} earlier lines not shown (copy the output to get them all)
        </span>
      ) : null}
      {spans.map((s, i) => {
        const plain = !s.fg && !s.bg && !s.bold && !s.dim && !s.italic && !s.underline;
        if (plain) return s.text;
        return (
          <span
            key={i}
            className={cn(
              s.fg && FG_CLASS[s.fg],
              s.bg && BG_CLASS[s.bg],
              s.bold && "font-semibold",
              s.dim && "opacity-70",
              s.italic && "italic",
              s.underline && "underline",
            )}
          >
            {s.text}
          </span>
        );
      })}
    </pre>
  );
});
