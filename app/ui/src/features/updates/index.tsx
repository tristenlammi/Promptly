import { ArrowUpCircle } from "lucide-react";
import { useState } from "react";
import { Button, ConfirmDialog, toast } from "@/components/ui";
import { errorMessage } from "@/lib/engine/types";
import { useThreadsStore } from "@/stores";
import { updates, useUpdateStore } from "./store";

export { updates, useFollowUpdates, useUpdateStore } from "./store";

/** Asks before the app closes itself for a new version, and says what that cuts off. */
function RestartDialog({ version, auto, open, onOpenChange }: { version: string; auto: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const working = useThreadsStore((s) => Object.values(s.byId).filter((t) => t.status === "running" || t.status === "needs_you").length);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Restart to update to ${version}?`}
      description={
        working > 0
          ? `${working === 1 ? "A chat is" : `${working} chats are`} in the middle of something, and restarting stops ${working === 1 ? "it" : "them"} there.${auto ? " Or leave it: the update goes in by itself the next time the app starts." : ""}`
          : "The app closes, updates and opens again. It takes a few seconds. Your chats and projects stay as they are."
      }
      confirmLabel={working > 0 ? "Stop and restart" : "Restart now"}
      cancelLabel="Later"
      destructive={working > 0}
      onConfirm={async () => {
        await updates()?.install();
      }}
    />
  );
}

/** The way to a newer version, when there is one: restart into it, or fetch it by hand. */
export function UpdateButton({ className, small }: { className?: string; small?: boolean }) {
  const state = useUpdateStore((s) => s.state);
  const [asking, setAsking] = useState(false);
  const version = state?.version ?? "";
  if (state?.stage === "ready")
    return (
      <>
        <Button variant="primary" size={small ? "sm" : undefined} className={className} onClick={() => setAsking(true)}>
          {small ? <ArrowUpCircle /> : null} {small ? `Update to ${version}` : "Restart to update"}
        </Button>
        <RestartDialog version={version} auto={state.auto} open={asking} onOpenChange={setAsking} />
      </>
    );
  if (state?.stage === "by_hand")
    return (
      <Button
        size={small ? "sm" : undefined}
        className={className}
        onClick={() => updates()?.install().catch((e) => toast.error("Couldn't open the install page", { description: errorMessage(e) }))}
      >
        {small ? <ArrowUpCircle /> : null} {small ? `Get version ${version}` : "Open the install page"}
      </Button>
    );
  return null;
}

/** In the row at the top, where the sidebar isn't: leads to the settings, as a question asked here
 *  would open behind Promptly's page. */
export function UpdateHint({ onOpen }: { onOpen: () => void }) {
  const state = useUpdateStore((s) => s.state);
  if (state?.stage !== "ready" && state?.stage !== "by_hand") return null;
  return (
    <Button variant="ghost" size="sm" icon={<ArrowUpCircle className="text-accent-text" />} title={`Version ${state.version} is ready`} onClick={onOpen}>
      Update
    </Button>
  );
}

/** At the foot of the sidebar, only while there is a newer version to be had. */
export function UpdateNotice() {
  const stage = useUpdateStore((s) => s.state?.stage);
  if (stage !== "ready" && stage !== "by_hand") return null;
  return (
    <div className="shrink-0 px-2 pb-2">
      <UpdateButton small className="w-full" />
    </div>
  );
}
