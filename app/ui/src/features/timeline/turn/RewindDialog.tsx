import { useEffect, useState } from "react";
import { Callout, ConfirmDialog, SegmentedControl, toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { plural } from "@/lib/format";
import type { CommitsSinceResult, Turn } from "@/protocol";
import { useThreadDetailStore } from "@/stores/threadDetail";

export type RewindScope = "files" | "files_and_conversation" | "conversation";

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
 * "Rewind to before this": puts the workspace back to how it was just before this turn, and with
 * the conversation option also removes this turn and every later one. The engine keeps a saved
 * point of the current state, so it can be undone. Work that was committed or merged since is
 * not taken back with the files, which leaves git thinking somebody removed it: the dialog says
 * so, and then leaves the files alone unless told otherwise.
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
  const [chosen, setChosen] = useState<RewindScope | null>(null);
  const [since, setSince] = useState<CommitsSinceResult | null>(null);
  useEffect(() => {
    let gone = false;
    call("checkpoints.commits_since", { thread_id: threadId, turn_id: turn.id }).then(
      (r) => !gone && setSince(r),
      () => {
        // Not known: the choice is then offered as for a folder where nothing was committed.
      },
    );
    return () => {
      gone = true;
    };
  }, [threadId, turn.id]);
  const committed = since?.commits ?? 0;
  const scope = chosen ?? (committed ? "conversation" : "files");
  const later = useThreadDetailStore((s) => {
    const ids = s.details[threadId]?.data?.turnIds ?? [];
    return Math.max(0, ids.length - 1 - ids.indexOf(turn.id));
  });
  const confirm = async () => {
    if (scope === "conversation") {
      await call("threads.rewind", { thread_id: threadId, before_turn_id: turn.id });
      toast.success("The conversation goes back to before that message", { description: "The files were left as they are." });
      return;
    }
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
      description={
        scope === "conversation"
          ? "The conversation goes back to just before this message. The files stay as they are."
          : "The workspace goes back to how it was just before this message. A saved point of how it is now is kept first, so this can be undone."
      }
      confirmLabel="Rewind"
      destructive={scope !== "files"}
      onConfirm={confirm}
    >
      <div className="flex flex-col gap-2">
        <SegmentedControl<RewindScope>
          aria-label="What to rewind"
          value={scope}
          onChange={setChosen}
          segments={[
            { value: "files", label: "Files only" },
            { value: "conversation", label: "Conversation only" },
            { value: "files_and_conversation", label: "Files and conversation" },
          ]}
        />
        <p className="text-sm text-fg-muted">
          {scope === "files"
            ? "The conversation stays as it is; the agent still remembers this turn."
            : `This turn${later ? ` and the ${plural(later, "turn")} after it` : ""} will be removed from the thread, and the agent forgets ${later ? "them" : "it"} where it can.`}
        </p>
        {committed ? (
          <Callout tone={scope === "conversation" ? "info" : "warning"}>
            {plural(committed, "commit")} {committed === 1 ? "was" : "were"} made since then{since?.latest ? `, the newest “${since.latest}”` : ""}.{" "}
            {scope === "conversation"
              ? "That work stays as it is."
              : "Putting the files back does not take them back: git will show that work as removed, and your next commit could undo it."}
          </Callout>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
