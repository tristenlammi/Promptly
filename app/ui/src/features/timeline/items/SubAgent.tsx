import { Bot, Copy } from "lucide-react";
import { IconButton, Markdown } from "@/components/ui";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/format";
import type { Item } from "@/protocol";
import { useChildItemIds, useThreadDetailStore } from "@/stores";
import { isOpenRequest } from "@/features/approvals/openRequests";
import { copyText } from "../model/actions";
import { useExpanded } from "../model/collapse";
import { RowShell } from "../parts/RowShell";
import { ItemRow } from "./ItemRow";

type Kind = Extract<Item["kind"], { type: "sub_agent" }>;

/**
 * A helper agent of the agent's own: one line, with its task, its items and what it found
 * behind it. It opens by itself only when something in it waits for the person.
 */
export function SubAgent({ item }: { item: Item }) {
  const k = item.kind as Kind;
  const children = useChildItemIds(item.thread_id, item.id);
  const [opened, toggle] = useExpanded(item.id, false);
  const waits = useThreadDetailStore((s) => {
    const items = s.details[item.thread_id]?.data?.items;
    return children.some((id) => !!items?.[id] && isOpenRequest(items[id]));
  });
  const open = opened || waits;
  const running = item.status === "in_progress";
  return (
    <div className={cn("min-w-0", open && "rounded-lg border border-border-subtle bg-surface px-1 py-0.5")} data-sub-agent>
      <RowShell
        icon={<Bot />}
        label={`Helper agent ${k.name ?? ""}`}
        title={
          <>
            <span className="font-medium text-fg">{k.name ?? "Helper agent"}</span>
            <span className="ml-2 text-fg-subtle">{k.prompt}</span>
          </>
        }
        meta={
          k.model || children.length ? (
            <span>
              {k.model ? <span title="The model this helper ran on">{k.model}</span> : null}
              {k.model && children.length ? " · " : null}
              {children.length ? plural(children.length, "step") : null}
            </span>
          ) : null
        }
        status={item.status}
        open={open}
        onToggle={toggle}
        actions={<IconButton size="xs" label="Copy task" icon={<Copy />} onClick={() => void copyText(k.prompt, "Task copied")} />}
      >
        <div className="flex flex-col gap-2 pr-1 pb-1">
          <p className="text-sm whitespace-pre-wrap text-fg-muted">
            <span className="text-fg-subtle">Task: </span>
            {k.prompt}
          </p>
          {children.length ? (
            <div className="flex flex-col gap-0.5 border-l-2 border-border pl-2">
              {children.map((id) => (
                <ItemRow key={id} threadId={item.thread_id} itemId={id} />
              ))}
            </div>
          ) : running ? (
            <p className="pp-shimmer-text text-sm">Starting…</p>
          ) : null}
        </div>
      </RowShell>
      {k.summary && open ? (
        <div className="mt-0.5 mr-1.5 mb-1.5 ml-[30px] text-fg-muted">
          <Markdown className="text-sm [&_li]:text-sm [&_p]:my-0.5 [&_p]:text-sm">{k.summary}</Markdown>
        </div>
      ) : null}
    </div>
  );
}
