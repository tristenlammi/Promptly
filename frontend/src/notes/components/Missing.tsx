import { CloudOff, Loader2, StickyNote } from "lucide-react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { EmptyState } from "@/components/shared/EmptyState";

/** A note that can't be shown: still coming, gone, not shared with you any
 *  more (what you last saw can be kept), or not on this device yet. */
export function Missing({ state, lost, onBack, onKeep }: { state: "idle" | "loading" | "gone"; lost: boolean; onBack: () => void; onKeep: () => void }) {
  const back = (
    <Button variant={lost ? "ghost" : "secondary"} onClick={onBack}>
      Back to notes
    </Button>
  );
  return (
    <Dialog open onClose={onBack} label="Note" size="sm">
      {lost ? (
        <EmptyState
          icon={<StickyNote className="h-5 w-5" />}
          title="This note isn't shared with you any more"
          description="Its owner took you off it, or deleted it. You can keep a copy of what you last saw."
          action={
            <Button variant="primary" onClick={onKeep}>
              Keep a copy
            </Button>
          }
          secondaryAction={back}
        />
      ) : state === "loading" ? (
        <p role="status" className="flex items-center justify-center gap-2 py-12 text-[15px] text-[var(--text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Opening the note
        </p>
      ) : (
        <EmptyState
          icon={state === "gone" ? <StickyNote className="h-5 w-5" /> : <CloudOff className="h-5 w-5" />}
          title={state === "gone" ? "This note isn't here any more" : "This note isn't on this device yet"}
          description={state === "gone" ? "It was deleted, or it's no longer shared with you." : "Connect to open it."}
          action={back}
        />
      )}
    </Dialog>
  );
}
