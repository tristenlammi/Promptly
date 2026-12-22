import { toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { CheckpointsRestoreResult, FileDiff } from "@/protocol";

/** The paths a restore must touch for these files: a renamed file's old name too. */
export function restorePaths(files: FileDiff[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    out.add(f.path);
    if (f.old_path) out.add(f.old_path);
  }
  return [...out];
}

/** Puts files back to a saved point (all of the workspace when `paths` is null). */
export function restore(threadId: string, checkpointId: string, paths: string[] | null): Promise<CheckpointsRestoreResult> {
  return call("checkpoints.restore", { thread_id: threadId, checkpoint_id: checkpointId, paths, rewind_conversation: false });
}

function notRestoredText(list: string[]): string {
  const shown = list.slice(0, 5).join(", ");
  return list.length > 5 ? `${shown} and ${list.length - 5} more` : shown;
}

/**
 * Says what a revert did, with "Undo" (back to the saved point taken just before it, for the
 * same paths). Files that could not be written are named.
 */
export function announceRevert(threadId: string, result: CheckpointsRestoreResult, what: string, paths: string[] | null, after?: () => void): void {
  const undo = async () => {
    try {
      const r = await restore(threadId, result.undo_checkpoint_id, paths);
      if (r.not_restored.length) toast.warning("Undone, except some files", { description: `Couldn't write ${notRestoredText(r.not_restored)}. Is it open in another program?` });
      else toast.success("Undone");
    } catch (e) {
      toast.error("Couldn't undo", { description: errorMessage(e) });
    }
    after?.();
  };
  if (result.not_restored.length)
    toast.warning(`Reverted ${what}, except ${result.not_restored.length} file${result.not_restored.length === 1 ? "" : "s"}`, {
      description: `Couldn't write ${notRestoredText(result.not_restored)}. Is it open in another program?`,
      action: { label: "Undo", onClick: () => void undo() },
      duration: 12000,
    });
  else
    toast.success(`Reverted ${what}`, {
      description: result.restored === 1 ? "1 file put back." : `${result.restored} files put back.`,
      action: { label: "Undo", onClick: () => void undo() },
      duration: 10000,
    });
}
