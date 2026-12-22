import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { IconButton, Input } from "@/components/ui";
import { closeFind, setFindQuery, useFind } from "./store";

/**
 * The find bar of a thread: words to look for, which hit of how many, next and previous.
 * It takes a row of its own above the timeline, so it covers nothing, and searches the whole
 * thread, not only what is drawn.
 */
export function FindBar({
  threadId,
  count,
  current,
  onStep,
}: {
  threadId: string;
  /** How many places in the thread hold the words. */
  count: number;
  /** The current one, counted from 0. */
  current: number;
  /** Go to the next (1) or the previous (-1) one. */
  onStep: (by: 1 | -1) => void;
}) {
  const find = useFind(threadId);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!find.open) return;
    input.current?.focus();
    input.current?.select();
  }, [find.open, find.focusSignal]);

  if (!find.open) return null;
  const asked = find.query.trim().length > 0;
  const status = !asked ? "" : count === 0 ? "Not found" : `${current + 1} of ${count}`;

  return (
    <div
      role="search"
      aria-label="Find in this thread"
      className="flex shrink-0 items-center justify-end gap-1 border-b border-border-subtle bg-surface px-3 py-1"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          // Escape closes the bar; it must not also stop the agent.
          e.preventDefault();
          e.stopPropagation();
          closeFind(threadId);
        } else if (e.key === "Enter") {
          e.preventDefault();
          if (count > 0) onStep(e.shiftKey ? -1 : 1);
        }
      }}
    >
      <Input
        ref={input}
        size="sm"
        className="w-56 max-w-full"
        leading={<Search />}
        value={find.query}
        onChange={(e) => setFindQuery(threadId, e.target.value)}
        placeholder="Find in this thread"
        aria-label="Find in this thread"
        spellCheck={false}
        autoComplete="off"
      />
      <span
        role="status"
        aria-live="polite"
        className={`min-w-16 px-1 text-center text-xs tabular-nums ${asked && count === 0 ? "text-danger-text" : "text-fg-muted"}`}
      >
        {status}
      </span>
      <IconButton size="sm" label="Previous (Shift+Enter)" icon={<ChevronUp />} disabled={count === 0} onClick={() => onStep(-1)} />
      <IconButton size="sm" label="Next (Enter)" icon={<ChevronDown />} disabled={count === 0} onClick={() => onStep(1)} />
      <IconButton size="sm" label="Close (Esc)" icon={<X />} onClick={() => closeFind(threadId)} />
    </div>
  );
}
