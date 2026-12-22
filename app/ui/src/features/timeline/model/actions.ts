import { toast } from "@/components/ui";
import { runCommand } from "@/lib/commands";
import { workspaceRelative } from "@/lib/paths";
import { useThreadDetailStore } from "@/stores";

/** What the timeline asks of other parts of the app, through their commands. */

export interface ShowTurnChangesDetail {
  threadId: string;
  turnId: string;
}

export interface RevealFileDetail {
  threadId: string;
  /** Relative to the thread's workspace (or absolute, as the agent wrote it). */
  path: string;
  /** 1-based. */
  line?: number;
}

/** Opens the Changes panel on one turn. */
export function showTurnChanges({ threadId, turnId }: ShowTurnChangesDetail): void {
  runCommand("changes.showTurn", { threadId, turnId });
}

/** Opens a file the agent named in the Files panel. */
export function revealFile({ threadId, path, line }: RevealFileDetail): void {
  const root = useThreadDetailStore.getState().details[threadId]?.data?.thread.workspace.path;
  const rel = workspaceRelative(path, root);
  if (!rel) {
    toast("That file is outside this thread's folder", { description: path });
    return;
  }
  runCommand("files.openFile", { workspace: { kind: "thread", thread_id: threadId }, path: rel, ...(line ? { line } : {}) });
}

export { copyText } from "@/lib/clipboard";
