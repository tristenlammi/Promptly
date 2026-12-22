import { TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { Tooltip } from "@/components/ui";
import { call } from "@/lib/engine";
import { plural } from "@/lib/format";
import type { Checkpoint } from "@/protocol";
import { useTurnIds } from "@/stores";

export interface Gaps {
  tooLarge: string[];
  unreadable: string[];
}

/** What the saved points with these ids do not hold, each path once. */
export function gapsOf(checkpoints: Checkpoint[], ids: string[]): Gaps {
  const want = new Set(ids);
  const tooLarge = new Set<string>();
  const unreadable = new Set<string>();
  for (const c of checkpoints) {
    if (!want.has(c.id)) continue;
    for (const p of c.too_large ?? []) tooLarge.add(p);
    for (const p of c.unreadable ?? []) unreadable.add(p);
  }
  return { tooLarge: [...tooLarge], unreadable: [...unreadable] };
}

/** The gaps of the saved points a scope compares (asked again when the thread's turns change). */
export function useCheckpointGaps(threadId: string, ids: string[]): Gaps | null {
  const turnCount = useTurnIds(threadId).length;
  const key = ids.join("\u0000");
  const [gaps, setGaps] = useState<Gaps | null>(null);
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    call("checkpoints.list", { thread_id: threadId })
      .then((r) => !cancelled && setGaps(gapsOf(r.checkpoints, key.split("\u0000"))))
      .catch(() => {
        // Without the list the note is left out; the diff itself still shows.
      });
    return () => {
      cancelled = true;
    };
  }, [threadId, key, turnCount]);
  return key ? gaps : null;
}

function list(paths: string[]): string {
  const shown = paths.slice(0, 3).join(", ");
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown;
}

/**
 * One line under the diff when the saved points behind it leave files out: those files are not
 * put back by Revert or Rewind.
 */
export function CoverageNote({ threadId, ids }: { threadId: string; ids: string[] }) {
  const gaps = useCheckpointGaps(threadId, ids);
  if (!gaps || (gaps.tooLarge.length === 0 && gaps.unreadable.length === 0)) return null;
  const parts: string[] = [];
  if (gaps.tooLarge.length) parts.push(`${plural(gaps.tooLarge.length, "file")} larger than 50 MB (${list(gaps.tooLarge)})`);
  if (gaps.unreadable.length) parts.push(`${plural(gaps.unreadable.length, "path")} that couldn't be read (${list(gaps.unreadable)})`);
  const all = [...gaps.tooLarge, ...gaps.unreadable].join("\n");
  return (
    <div role="note" aria-label="Not covered by rewind" className="flex shrink-0 items-start gap-1.5 border-t border-border-subtle bg-warning-soft px-2 py-1.5 text-xs text-fg-muted">
      <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning-text" aria-hidden />
      <Tooltip content={<span className="whitespace-pre-line font-mono">{all}</span>}>
        <span tabIndex={0} className="min-w-0 rounded-xs focus-ring">
          Revert and Rewind leave these as they are: {parts.join("; ")}.
        </span>
      </Tooltip>
    </div>
  );
}
