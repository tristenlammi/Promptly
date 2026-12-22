import { writeClipboard } from "@/lib/clipboard";
import { Check, Copy, WrapText } from "lucide-react";
import { memo, useEffect, useState, type CSSProperties } from "react";
import type { ThemedToken } from "shiki";
import { cn } from "@/lib/cn";
import { IconButton } from "../IconButton";
import { useCodeFontSize } from "./fontSize";
import { tokenize } from "./highlighter";

export interface CodeBlockProps {
  code: string;
  /** A language tag ("ts", "rust", "bash") or none for plain text. */
  language?: string | null;
  /** Shown in the header instead of the language. */
  filename?: string;
  lineNumbers?: boolean;
  /** Start wrapped (the person can toggle it). */
  wrap?: boolean;
  /** Taller than this scrolls (CSS length). Default 480px. */
  maxHeight?: string;
  /** Hide the header row (language, copy). */
  bare?: boolean;
  className?: string;
}

/**
 * Highlighted code, both themes at once. Plain text shows at once and colours arrive when the
 * language has loaded; while the text streams, lines already coloured stay coloured and new
 * lines show plain until the next pass, so nothing jumps.
 */
export const CodeBlock = memo(function CodeBlock({
  code,
  language,
  filename,
  lineNumbers = false,
  wrap: wrapInitially = false,
  maxHeight = "480px",
  bare = false,
  className,
}: CodeBlockProps) {
  const [tokens, setTokens] = useState<ThemedToken[][] | null>(null);
  const [wrap, setWrap] = useState(wrapInitially);
  const [copied, setCopied] = useState(false);
  const fontSize = useCodeFontSize();

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      void tokenize(code, language).then((tk) => {
        if (!cancelled) setTokens(tk);
      });
    }, 80);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [code, language]);

  const lines = code.replace(/\n$/, "").split("\n");

  const copy = async () => {
    try {
      await writeClipboard(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // Clipboard refused (no focus, no permission): nothing to do.
    }
  };

  return (
    <div className={cn("pp-codeblock group/code overflow-hidden rounded-lg border border-border bg-subtle", className)}>
      {bare ? null : (
        <div className="flex h-7 items-center gap-2 border-b border-border-subtle pl-3 pr-1 text-xs text-fg-subtle">
          <span className="min-w-0 flex-1 truncate font-mono">{filename ?? language ?? "text"}</span>
          <IconButton
            size="xs"
            label={wrap ? "Don't wrap lines" : "Wrap lines"}
            icon={<WrapText />}
            active={wrap}
            onClick={() => setWrap((w) => !w)}
          />
          <IconButton size="xs" label={copied ? "Copied" : "Copy"} icon={copied ? <Check /> : <Copy />} onClick={() => void copy()} />
        </div>
      )}
      <pre
        className={cn("shiki overflow-auto px-3 py-2 font-mono leading-[1.55]", wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre")}
        style={{ maxHeight, fontSize }}
      >
        <code className={cn(lineNumbers && "grid grid-cols-[auto_1fr] gap-x-4")}>
          {lines.map((line, i) => (
            <Line key={i} n={i + 1} text={line} tokens={tokens?.[i]} lineNumbers={lineNumbers} />
          ))}
        </code>
      </pre>
    </div>
  );
});

function Line({
  n,
  text,
  tokens,
  lineNumbers,
}: {
  n: number;
  text: string;
  tokens: ThemedToken[] | undefined;
  lineNumbers: boolean;
}) {
  const usable = tokens && tokens.map((t) => t.content).join("") === text;
  const body = usable ? (
    tokens.map((t, j) => (
      <span key={j} style={t.htmlStyle as CSSProperties | undefined}>
        {t.content}
      </span>
    ))
  ) : (
    <span>{text}</span>
  );
  if (!lineNumbers)
    return (
      <span className="block min-h-[1.55em]">
        {body}
        {"\n"}
      </span>
    );
  return (
    <>
      <span className="select-none text-right text-fg-subtle/70" aria-hidden>
        {n}
      </span>
      <span className="block min-h-[1.55em]">{body}</span>
    </>
  );
}
