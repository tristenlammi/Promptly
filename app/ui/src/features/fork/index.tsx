import { useState } from "react";
import { navigate } from "@/app/router";
import { ConfirmDialog, SegmentedControl, toast } from "@/components/ui";
import { setDraft } from "@/features/composer/draftStore";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { InputPart, Turn } from "@/protocol";

/**
 * Forks a thread: a thread of its own that starts as a copy of this one up to a turn (the
 * last finished one when none is named), in the same folder, with an agent that remembers
 * the conversation up to there. Opens the fork. The thread itself is left as it was.
 */
export async function forkThread(threadId: string, turnId?: string): Promise<string | null> {
  try {
    const fork = await call("threads.fork", { thread_id: threadId, turn_id: turnId ?? null });
    navigate({ name: "thread", threadId: fork.id });
    toast.success("Forked", { description: "This is a copy to try another way in. The first thread is as it was. Both work in the same folder." });
    return fork.id;
  } catch (e) {
    toast.error("Couldn't fork the thread", { description: errorMessage(e) });
    return null;
  }
}

/** What a sent message becomes in the message box again: its words, mentions in their places. */
export function draftOf(parts: readonly InputPart[]): { text: string; mentions: { path: string; isDir: boolean }[] } {
  let text = "";
  const mentions: { path: string; isDir: boolean }[] = [];
  for (const p of parts) {
    const piece = p.type === "text" ? p.text : p.type === "mention" ? `@${p.path}` : "";
    // An element picked in the preview was a block of its own; it is not what the person wrote.
    if (!piece || piece.startsWith("[Element picked in the preview") || piece.startsWith("[Terminal output from the ")) continue;
    if (text && !/\s$/.test(text) && !/^\s/.test(piece)) text += " ";
    text += piece;
    if (p.type === "mention" && !mentions.some((m) => m.path === p.path)) mentions.push({ path: p.path, isDir: false });
  }
  return { text: text.trim(), mentions };
}

type Scope = "conversation" | "files_too";

/**
 * "Edit and resend": takes the conversation back to just before a message (it and all that
 * followed are removed, and the agent no longer remembers them) and puts the message back in
 * the box to change and send again. The files stay as they are unless asked otherwise.
 */
export function EditResendDialog({
  threadId,
  turn,
  parts,
  remembers,
  open,
  onOpenChange,
}: {
  threadId: string;
  turn: Pick<Turn, "id" | "checkpoint_before">;
  parts: readonly InputPart[];
  /** The agent can be picked up from before the message; otherwise it starts afresh. */
  remembers: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [scope, setScope] = useState<Scope>("conversation");
  const canRestore = !!turn.checkpoint_before;
  const confirm = async () => {
    if (scope === "files_too" && turn.checkpoint_before) {
      const res = await call("checkpoints.restore", {
        thread_id: threadId,
        checkpoint_id: turn.checkpoint_before,
        paths: null,
        rewind_conversation: true,
        before_turn_id: turn.id,
      });
      if (res.rewind_error) throw new Error(res.rewind_error);
    } else {
      await call("threads.rewind", { thread_id: threadId, before_turn_id: turn.id });
    }
    setDraft(threadId, { ...draftOf(parts), attachments: [] });
    // The person changes it and sends it again.
    setTimeout(() => document.querySelector<HTMLTextAreaElement>("[data-thread-main] textarea[aria-label='Message']")?.focus(), 50);
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Edit this message and send it again?"
      description={
        remembers
          ? "This message and everything after it are removed from the thread, and the agent no longer remembers them. The message goes back in the box for you to change."
          : "This message and everything after it are removed from the thread. This agent can't be taken back part of the way, so it starts afresh and remembers none of the thread. The message goes back in the box for you to change."
      }
      confirmLabel="Edit and resend"
      destructive
      onConfirm={confirm}
    >
      {canRestore ? (
        <div className="mt-3">
          <SegmentedControl<Scope>
            size="sm"
            aria-label="What happens to the files"
            value={scope}
            onChange={setScope}
            segments={[
              { value: "conversation", label: "Leave the files as they are" },
              { value: "files_too", label: "Put the files back too" },
            ]}
          />
          <p className="mt-1.5 text-xs text-fg-subtle">
            {scope === "files_too"
              ? "The folder goes back to how it was just before this message. A saved point of how it is now is kept first."
              : "What the agent changed since then stays in the folder."}
          </p>
        </div>
      ) : null}
    </ConfirmDialog>
  );
}
