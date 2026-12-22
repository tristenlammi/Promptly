import { useState } from "react";
import { Button, Checkbox, Dialog } from "@/components/ui";
import { useCurrentThreadId } from "@/app/context";
import { navigate } from "@/app/router";
import { isEngineError, errorMessage } from "@/lib/engine";
import type { Thread } from "@/protocol";
import { deleteThread } from "./ops";

/**
 * Asks before deleting a thread. For a worktree thread it offers to remove the worktree and its
 * branch too; when the engine refuses because the worktree has work in no commit, it shows the
 * engine's sentence and offers "Remove anyway", which asks again with `force`.
 */
export function DeleteThreadDialog({ thread, onClose }: { thread: Thread; onClose: () => void }) {
  const current = useCurrentThreadId();
  const isWorktree = thread.workspace.kind === "worktree";
  const [removeWorktree, setRemoveWorktree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const run = async (force: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await deleteThread(thread, removeWorktree, force);
      if (current === thread.id) navigate({ name: "home" });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setConflict(isEngineError(e) && e.code === "conflict" && removeWorktree);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !busy) onClose();
      }}
      size="sm"
      title="Delete this thread?"
      description={`"${thread.title}" and its conversation will be gone for good. This cannot be undone.`}
      hideClose
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {conflict ? (
            <Button variant="danger" loading={busy} onClick={() => void run(true)} autoFocus>
              Remove anyway
            </Button>
          ) : (
            <Button variant="danger" loading={busy} onClick={() => void run(false)} autoFocus>
              Delete
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-2 pb-1">
        {isWorktree ? (
          <Checkbox
            checked={removeWorktree}
            onChange={(c) => {
              setRemoveWorktree(c);
              setConflict(false);
              setError(null);
            }}
            disabled={busy}
            label="Also remove its worktree and branch"
            description={thread.workspace.branch ? `The folder and the branch ${thread.workspace.branch}.` : "The folder it works in."}
          />
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger-text">
            {error}
            {conflict ? " Remove anyway to lose that work." : ""}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
