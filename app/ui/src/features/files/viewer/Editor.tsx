import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { codeLineHeight, useCodeFontSize } from "@/components/ui";
import { cn } from "@/lib/cn";

interface Props {
  value: string;
  onChange: (value: string) => void;
  /** Place the caret on this line and scroll to it; a new `nonce` repeats it. */
  target: { line: number; nonce: number } | null;
  /**
   * A place found by the find bar: it is selected, scrolled to and its line marked, without
   * the editor taking the keys from the find bar. A new `nonce` repeats it.
   */
  found?: { line: number; start: number; end: number; nonce: string } | null;
  /** The text the file was opened with, to pick tabs or spaces. */
  indentFrom: string;
  className?: string;
}

/** Tabs if the file uses them, else 4 spaces when it is indented in fours, else 2. */
export function detectIndent(text: string): string {
  let min = Infinity;
  let seen = 0;
  for (const line of text.split("\n", 400)) {
    if (line.startsWith("\t")) return "\t";
    const m = /^( +)\S/.exec(line);
    if (m?.[1]) {
      min = Math.min(min, m[1].length);
      if (++seen > 60) break;
    }
  }
  return min >= 4 ? "    " : "  ";
}

/**
 * A plain text editor: a textarea (fast, with the browser's own undo, selection and IME) and a
 * line-number column kept in step with it. Lines never wrap, so a number always sits beside its
 * line. Tab indents, Shift+Tab outdents.
 */
export function Editor({ value, onChange, target, found = null, indentFrom, className }: Props) {
  const [scrollTop, setScrollTop] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const indent = useMemo(() => detectIndent(indentFrom), [indentFrom]);
  // The same size and line height as the read-only view, so the two line up.
  const fontSize = useCodeFontSize();
  const lineHeight = codeLineHeight(fontSize);

  const count = useMemo(() => {
    let n = 1;
    for (let i = value.indexOf("\n"); i >= 0; i = value.indexOf("\n", i + 1)) n++;
    return n;
  }, [value]);
  const numbers = useMemo(() => Array.from({ length: count }, (_, i) => i + 1).join("\n"), [count]);

  useEffect(() => {
    area.current?.focus();
  }, []);

  const targetNonce = target?.nonce;
  const targetLine = target?.line;
  useEffect(() => {
    const ta = area.current;
    if (!ta || targetLine === undefined) return;
    const lines = ta.value.split("\n");
    const idx = Math.max(0, Math.min(lines.length - 1, targetLine - 1));
    let start = 0;
    for (let i = 0; i < idx; i++) start += (lines[i]?.length ?? 0) + 1;
    ta.focus();
    // The caret goes to the line; nothing is selected, so the next key adds to the line
    // instead of replacing it.
    ta.setSelectionRange(start, start);
    ta.scrollTop = Math.max(0, idx * lineHeight - ta.clientHeight / 2);
    // Only a new request moves the caret.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetNonce]);

  const foundNonce = found?.nonce;
  useEffect(() => {
    const ta = area.current;
    if (!ta || !found) return;
    const lines = ta.value.split("\n");
    const idx = Math.max(0, Math.min(lines.length - 1, found.line - 1));
    let start = 0;
    for (let i = 0; i < idx; i++) start += (lines[i]?.length ?? 0) + 1;
    // Selected, so it is under the caret when the find bar closes; the keys stay where they are.
    ta.setSelectionRange(start + found.start, start + found.end);
    const top = idx * lineHeight;
    if (top < ta.scrollTop || top > ta.scrollTop + ta.clientHeight - 2 * lineHeight) {
      ta.scrollTop = Math.max(0, top - ta.clientHeight / 2);
    }
    setScrollTop(ta.scrollTop);
    // Only a new find moves the selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foundNonce]);

  /** Replaces a range through the browser's editing path where it can, so undo still works. */
  const replace = (ta: HTMLTextAreaElement, start: number, end: number, text: string, selStart: number, selEnd: number) => {
    ta.setSelectionRange(start, end);
    const done = typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
    if (!done) ta.setRangeText(text, start, end, "end");
    ta.setSelectionRange(selStart, selEnd);
    onChange(ta.value);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    const ta = e.currentTarget;
    const { selectionStart: s, selectionEnd: en, value: v } = ta;
    const multi = v.slice(s, en).includes("\n");
    if (!e.shiftKey && !multi) {
      replace(ta, s, en, indent, s + indent.length, s + indent.length);
      return;
    }
    const lineStart = v.lastIndexOf("\n", s - 1) + 1;
    const endAt = en > s && v[en - 1] === "\n" ? en - 1 : en;
    const next = v.indexOf("\n", endAt);
    const lineEnd = next < 0 ? v.length : next;
    const block = v.slice(lineStart, lineEnd);
    const lines = block.split("\n");
    let firstDelta = 0;
    let total = 0;
    const out = lines.map((l, i) => {
      if (e.shiftKey) {
        const m = l.startsWith("\t") ? 1 : Math.min(indent.length, /^ */.exec(l)?.[0].length ?? 0);
        if (i === 0) firstDelta = -m;
        total -= m;
        return l.slice(m);
      }
      if (i === 0) firstDelta = indent.length;
      total += indent.length;
      return indent + l;
    });
    replace(ta, lineStart, lineEnd, out.join("\n"), Math.max(lineStart, s + firstDelta), en + total);
  };

  return (
    <div className={cn("relative flex h-full min-h-0 overflow-hidden bg-canvas font-mono [font-variant-ligatures:none]", className)} style={{ fontSize }}>
      {found ? (
        <div
          aria-hidden
          data-testid="editor-found-line"
          className="pointer-events-none absolute inset-x-0 border-y border-warning-border bg-warning-soft"
          // 8px: the padding above the first line.
          style={{ top: 8 + (found.line - 1) * lineHeight - scrollTop, height: lineHeight }}
        />
      ) : null}
      <pre
        ref={gutter}
        aria-hidden
        className="m-0 w-auto shrink-0 select-none overflow-hidden pb-5 pl-2 pr-3 pt-2 text-right text-fg-subtle/70"
        style={{ lineHeight: `${lineHeight}px`, minWidth: `${String(count).length + 3}ch` }}
      >
        {numbers}
      </pre>
      <textarea
        ref={area}
        aria-label="File editor"
        value={value}
        wrap="off"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onScroll={(e) => {
          if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
          if (found) setScrollTop(e.currentTarget.scrollTop);
        }}
        className="relative m-0 min-w-0 flex-1 resize-none whitespace-pre border-0 bg-transparent pb-5 pr-3 pt-2 text-fg outline-none"
        style={{ lineHeight: `${lineHeight}px`, tabSize: 4, overflow: "auto" }}
      />
    </div>
  );
}
