import { useState } from "react";
import { ConfirmDialog, SegmentedControl, toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { plural } from "@/lib/format";
import type { Turn } from "@/protocol";

export type RewindScope = "files" | "files_and_conversation";

/** The params of the restore call for a turn and a scope. Pure. */
export function rewindParams(threadId: string, turn: Pick<Turn, "id" | "checkpoint_before">, scope: RewindScope) {
  const conversation = scope === "files_and_conversation";
  return {
    thread_id: threadId,
    checkpoint_id: turn.checkpoint_before ?? "",
    paths: null,
    rewind_conversation: conversation,
    // Names the turn outright, so the engine does not have to work it out from the saved point.
    before_turn_id: conversation ? turn.id : null,
  };
}

/**
 * "Rewind to here": puts the workspace back to how it was just before this turn, and with
 * the conversation option also removes this turn and every later one. The engine keeps a saved
 * point of the current state, so it can be undone.
 */
export function RewindDialog({
  threadId,
  turn,
  open,
  onOpenChange,
}: {
  threadId: string;
  turn: Turn;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [scope, setScope] = useState<RewindScope>("files");
  const confirm = async () => {
    // The engine sends thread.reset when the conversation was taken back: the store asks again.
    const res = await call("checkpoints.restore", rewindParams(threadId, turn, scope));
    // The saved point of how things were just before this, so the rewind can be undone.
    const undo = {
      label: "Undo",
      onClick: () => {
        call("checkpoints.restore", { thread_id: threadId, checkpoint_id: res.undo_checkpoint_id, paths: null, rewind_conversation: false })
          .then(() => toast.success("Undone"))
          .catch((e: unknown) => toast.error("Couldn't undo", { description: errorMessage(e) }));
      },
    };
    if (res.rewind_error) {
      // The files went back; the conversation did not. Say so, and keep the undo point on offer.
      toast.warning("The files were rewound, but the conversation could not be", {
        description: res.rewind_error,
        action: undo,
        duration: 15000,
      });
    } else if (res.not_restored.length) {
      toast.warning(`Rewound, but ${plural(res.not_restored.length, "file")} could not be put back`, {
        description: `Close them in other programs and try again: ${res.not_restored.join(", ")}`,
        action: undo,
        duration: 12000,
      });
    } else {
      toast.success(res.restored ? `Rewound ${plural(res.restored, "file")}` : "Rewound: no files needed changing", {
        description: scope === "files_and_conversation" ? "The conversation goes back to before that message too." : undefined,
        action: undo,
        duration: 10000,
      });
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Rewind to before this turn?"
      description="The workspace goes back to how it was just before this message. A saved point of how it is now is kept first, so this can be undone."
      confirmLabel="Rewind"
      destructive={scope === "files_and_conversation"}
      onConfirm={confirm}
    >
      <div className="flex flex-col gap-2">
        <SegmentedControl<RewindScope>
          aria-label="What to rewind"
          value={scope}
          onChange={setScope}
          segments={[
            { value: "files", label: "Files only" },
            { value: "files_and_conversation", label: "Files and conversation" },
          ]}
        />
        <p className="text-sm text-fg-muted">
          {scope === "files"
            ? "The conversation stays as it is; the agent still remembers this turn."
            : "This turn and every one after it are removed from the thread, and the agent forgets them where it can."}
        </p>
      </div>
    </ConfirmDialog>
  );
}
