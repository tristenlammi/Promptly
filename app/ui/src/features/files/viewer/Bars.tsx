import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { IconButton, Input } from "@/components/ui";

interface FindProps {
  query: string;
  onQuery: (q: string) => void;
  count: number;
  /** Index of the current match; -1 when there is none. */
  index: number;
  onStep: (dir: 1 | -1) => void;
  onClose: () => void;
  /** Bumped to select the text again (Ctrl+F pressed while the bar is open). */
  focusSignal: number;
}

/** Find in the open file: plain text, case-insensitive, next and previous, a count. */
export function FindBar({ query, onQuery, count, index, onStep, onClose, focusSignal }: FindProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusSignal]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter") onStep(e.shiftKey ? -1 : 1);
    else if (e.key === "Escape") onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div role="search" className="flex shrink-0 items-center gap-1 border-b border-border-subtle bg-surface px-2 py-1">
      <Input
        ref={input}
        size="sm"
        className="min-w-0 flex-1"
        aria-label="Find in file"
        placeholder="Find in file"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={onKey}
        invalid={query !== "" && count === 0}
        autoComplete="off"
        spellCheck={false}
      />
      <span className="w-16 shrink-0 text-center text-xs tabular-nums text-fg-subtle" aria-live="polite">
        {query === "" ? "" : count === 0 ? "No results" : `${index + 1} of ${count}`}
      </span>
      <IconButton size="xs" label="Previous match" icon={<ArrowUp />} disabled={count === 0} onClick={() => onStep(-1)} />
      <IconButton size="xs" label="Next match" icon={<ArrowDown />} disabled={count === 0} onClick={() => onStep(1)} />
      <IconButton size="xs" label="Close find" icon={<X />} onClick={onClose} />
    </div>
  );
}

interface GotoProps {
  lineCount: number;
  onGo: (line: number) => void;
  onClose: () => void;
  focusSignal: number;
}

/** Go to a line number. */
export function GotoBar({ lineCount, onGo, onClose, focusSignal }: GotoProps) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusSignal]);
  const n = Number.parseInt(value, 10);
  const valid = Number.isFinite(n) && n >= 1;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      if (valid) {
        onGo(Math.min(n, Math.max(1, lineCount)));
        onClose();
      }
    } else if (e.key === "Escape") onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border-subtle bg-surface px-2 py-1">
      <Input
        ref={input}
        size="sm"
        className="min-w-0 flex-1"
        aria-label="Go to line"
        placeholder={`Go to line (1 to ${lineCount})`}
        inputMode="numeric"
        value={value}
        onChange={(e) => setValue(e.target.value.replace(/[^\d]/g, ""))}
        onKeyDown={onKey}
        autoComplete="off"
      />
      <IconButton size="xs" label="Close go to line" icon={<X />} onClick={onClose} />
    </div>
  );
}
