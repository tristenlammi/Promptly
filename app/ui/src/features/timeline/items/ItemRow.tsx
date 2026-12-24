import { memo } from "react";
import { cn } from "@/lib/cn";
import type { Item } from "@/protocol";
import { useItem } from "@/stores";
import { ItemBody } from "./ItemBody";

/**
 * One item, subscribed to by id: while text streams into an item, this row is the only thing
 * that renders again.
 */
export const ItemRow = memo(function ItemRow({ threadId, itemId, superseded }: { threadId: string; itemId: string; superseded?: boolean }) {
  const item = useItem(threadId, itemId);
  if (!item) return null;
  return (
    <div data-item-id={item.id} data-kind={item.kind.type} className={cn("min-w-0", SPACING[item.kind.type])}>
      <ItemBody item={item} superseded={superseded} />
    </div>
  );
});

/** Room around each kind: words breathe, one-line rows sit close together. */
const SPACING: Record<Item["kind"]["type"], string> = {
  user_message: "py-1.5",
  assistant_message: "py-1.5",
  reasoning: "py-px",
  command: "py-px",
  file_change: "py-px",
  file_read: "py-px",
  search: "py-px",
  web: "py-px",
  tool: "py-px",
  todos: "py-px",
  plan: "py-1.5",
  sub_agent: "py-1",
  approval: "py-1.5",
  question: "py-1.5",
  error: "py-1",
  notice: "py-2",
  goal: "py-1",
  team_plan: "py-1.5",
  variants: "py-1.5",
  job_done: "py-1.5",
};
