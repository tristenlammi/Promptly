import { FileDiff as FileDiffIcon } from "lucide-react";
import { ChangesView } from "./ChangesView";
import { EmptyState } from "@/components/ui";
import { registerChangesCommands } from "./memory";

/*
 * FEATURE SLOT: changes. The review panel: what the agent changed (in the whole thread, one
 * turn, or against git), file by file, with notes back to the agent and revert with undo.
 *
 * Other features open it on one turn with `runCommand("changes.showTurn", { threadId, turnId })`.
 */

registerChangesCommands();

export function ChangesPanel({ threadId }: { threadId: string | null }) {
  if (!threadId)
    return <EmptyState compact icon={<FileDiffIcon />} title="No thread open" description="Open a thread to review what its agent changed." />;
  return <ChangesView key={threadId} threadId={threadId} />;
}
