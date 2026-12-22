import { Circle, CircleCheck, CircleDot, ListChecks } from "lucide-react";
import { cn } from "@/lib/cn";
import type { Item, TodoStatus } from "@/protocol";
import { defaultExpanded, useExpanded } from "../model/collapse";
import { RowShell } from "../parts/RowShell";

type Kind = Extract<Item["kind"], { type: "todos" }>;

const ICON: Record<TodoStatus, typeof Circle> = { pending: Circle, in_progress: CircleDot, done: CircleCheck };

/**
 * The agent's to-do list, updated in place (the item is sent again whole when it changes). A
 * list that a later one in the same turn replaced shows as one line.
 */
export function Todos({ item, superseded }: { item: Item; superseded?: boolean }) {
  const k = item.kind as Kind;
  const [open, toggle] = useExpanded(item.id, defaultExpanded(item, { superseded }));
  const done = k.entries.filter((e) => e.status === "done").length;
  const current = k.entries.find((e) => e.status === "in_progress");
  const allDone = done === k.entries.length && k.entries.length > 0;
  return (
    <RowShell
      icon={<ListChecks />}
      title={
        <>
          <span className="text-fg">{superseded ? "Updated the to-do list" : "To-do"}</span>
          {!open && current ? <span className="ml-2 text-fg-subtle">{current.text}</span> : null}
        </>
      }
      meta={
        <span className={allDone ? "text-success-text" : undefined}>
          {done} of {k.entries.length} done
        </span>
      }
      open={open}
      onToggle={toggle}
    >
      <ul className="flex flex-col gap-0.5 py-0.5" aria-label="To-do list">
        {k.entries.map((e, i) => {
          const Icon = ICON[e.status];
          return (
            <li key={i} className="flex items-start gap-2 text-sm">
              <Icon
                aria-label={e.status === "done" ? "Done" : e.status === "in_progress" ? "In progress" : "Not started"}
                className={cn(
                  "mt-[3px] size-3.5 shrink-0",
                  e.status === "done" ? "text-success-text" : e.status === "in_progress" ? "text-accent-text" : "text-fg-subtle",
                )}
              />
              <span
                className={cn(
                  "min-w-0",
                  e.status === "done" && "text-fg-subtle line-through decoration-border-strong",
                  e.status === "in_progress" && "font-medium text-fg",
                  e.status === "pending" && "text-fg-muted",
                )}
              >
                {e.text}
              </span>
            </li>
          );
        })}
      </ul>
    </RowShell>
  );
}
