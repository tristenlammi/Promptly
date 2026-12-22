import { Brain, Copy } from "lucide-react";
import { IconButton, Markdown } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { Item } from "@/protocol";
import { copyText } from "../model/actions";
import { defaultExpanded, useExpanded } from "../model/collapse";
import { reasoningLabel } from "../model/describe";
import { RowActions, RowShell } from "../parts/RowShell";

type Kind<T extends Item["kind"]["type"]> = Extract<Item["kind"], { type: T }>;

/** The agent's words, as markdown. A caret shows while they stream. */
export function AssistantMessage({ item }: { item: Item }) {
  const k = item.kind as Kind<"assistant_message">;
  const streaming = item.status === "in_progress";
  return (
    <div className="group/row relative min-w-0 px-1.5">
      {k.text ? (
        <div className={cn("min-w-0 text-base text-fg", streaming && "pp-stream-caret")}>
          <Markdown>{k.text}</Markdown>
        </div>
      ) : streaming ? (
        <span className="pp-stream-caret-empty text-fg-subtle" aria-label="Writing" />
      ) : null}
      {k.text && !streaming ? (
        <RowActions className="top-0 right-0 translate-y-0">
          <IconButton size="xs" label="Copy as markdown" icon={<Copy />} onClick={() => void copyText(k.text, "Message copied")} />
        </RowActions>
      ) : null}
    </div>
  );
}

/** The agent's thinking: one quiet line ("Thought for 12s") that opens to the text. */
export function Reasoning({ item }: { item: Item }) {
  const k = item.kind as Kind<"reasoning">;
  const [open, toggle] = useExpanded(item.id, defaultExpanded(item));
  const running = item.status === "in_progress";
  return (
    <RowShell
      icon={<Brain />}
      title={reasoningLabel(item)}
      status={running ? "in_progress" : undefined}
      open={open}
      onToggle={k.text ? toggle : undefined}
      actions={
        k.text ? <IconButton size="xs" label="Copy thinking" icon={<Copy />} onClick={() => void copyText(k.text, "Thinking copied")} /> : null
      }
    >
      {k.text ? (
        <div className="border-l-2 border-border pl-3 text-sm text-fg-muted">
          <Markdown className="[&_p]:my-1">{k.text}</Markdown>
        </div>
      ) : null}
    </RowShell>
  );
}
