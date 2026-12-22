import { CircleAlert, Copy } from "lucide-react";
import { IconButton } from "@/components/ui";
import type { Item } from "@/protocol";
import { copyText } from "../model/actions";
import { RowActions } from "../parts/RowShell";

/** Something went wrong, in words: distinct, but not loud. */
export function ErrorNote({ item }: { item: Item }) {
  const k = item.kind as Extract<Item["kind"], { type: "error" }>;
  return (
    <div className="group/row relative flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-2.5 py-1.5 text-sm text-danger-text">
      <CircleAlert className="mt-[3px] size-3.5 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 whitespace-pre-wrap break-words" role="alert">
        {k.message}
      </p>
      <RowActions className="right-1">
        <IconButton size="xs" label="Copy error" icon={<Copy />} onClick={() => void copyText(k.message, "Error copied")} />
      </RowActions>
    </div>
  );
}

/** A note from the engine or the provider, not the agent: a quiet centred line. */
export function NoticeNote({ item }: { item: Item }) {
  const k = item.kind as Extract<Item["kind"], { type: "notice" }>;
  return (
    <div className="flex items-center gap-3 py-0.5 text-xs text-fg-subtle" role="note">
      <span className="h-px flex-1 bg-border-subtle" aria-hidden />
      <span className="max-w-[80%] text-center">{k.text}</span>
      <span className="h-px flex-1 bg-border-subtle" aria-hidden />
    </div>
  );
}
