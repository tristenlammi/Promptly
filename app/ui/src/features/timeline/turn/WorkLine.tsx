import { ChevronRight, ListTree } from "lucide-react";
import { memo } from "react";
import { useShallow } from "zustand/react/shallow";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/format";
import type { Item } from "@/protocol";
import { useThreadDetailStore } from "@/stores";
import { useExpanded, WORK_DEFAULT } from "../model/collapse";
import { workingLabel, workSummary } from "../model/describe";
import type { Row } from "../model/rows";

type WorkRow = Extract<Row, { type: "work" }>;

/**
 * The line a turn's steps fold behind. While they go on it names the one under way; after, it
 * says what they came to. It opens to every step.
 */
export const WorkLine = memo(function WorkLine({ threadId, row, onToggle }: { threadId: string; row: WorkRow; onToggle?: (line: HTMLElement) => void }) {
  const items = useThreadDetailStore(
    useShallow((s) => {
      const all = s.details[threadId]?.data?.items;
      return row.itemIds.map((id) => all?.[id]).filter((x): x is Item => !!x);
    }),
  );
  const [open, toggle] = useExpanded(row.key, WORK_DEFAULT);
  const now = row.live ? workingLabel(items.findLast((i) => i.status === "in_progress")).label : null;
  const { text, failed } = workSummary(items);
  const steps = plural(items.filter((i) => i.kind.type !== "assistant_message").length, "step");
  // Between two steps: what they have come to so far.
  const detail = now && now !== "Working" ? now : text || null;
  return (
    <button
      type="button"
      aria-expanded={open}
      title={open ? "Hide the steps" : "Show every step"}
      onClick={(e) => {
        onToggle?.(e.currentTarget);
        toggle();
      }}
      className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-sm text-fg-muted transition-colors duration-100 hover:bg-hover focus-ring"
    >
      <span className="flex size-4 shrink-0 items-center justify-center text-fg-subtle [&_svg]:size-3.5">
        <ListTree aria-hidden />
      </span>
      <span className="shrink-0 font-medium">{row.live ? "Working" : "Worked"}</span>
      {detail ? <span className="min-w-0 truncate text-fg-subtle">{detail}</span> : null}
      <span className="ml-auto flex shrink-0 items-center gap-2 text-xs tabular-nums text-fg-subtle">
        {failed > 0 ? <span>{failed} failed</span> : null}
        {steps}
      </span>
      <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform duration-150", open && "rotate-90")} />
    </button>
  );
});
