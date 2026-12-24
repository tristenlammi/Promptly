import { ArrowUpCircle } from "lucide-react";
import { useState } from "react";
import { Button, ConfirmDialog, toast } from "@/components/ui";
import { errorMessage } from "@/lib/engine/types";
import { useThreadsStore } from "@/stores";
import type { PpUpdateState } from "@/lib/shell";
import { later, updates, useUpdateStore } from "./store";

export { updates, useFollowUpdates, useUpdateStore } from "./store";

/** A newer version is to be had: put in place by a restart, or by hand. */
const newer = (s: PpUpdateState | null): s is PpUpdateState & { version: string } => s?.stage === "ready" || s?.stage === "by_hand";
const busy = (s: ReturnType<typeof useThreadsStore.getState>) => Object.values(s.byId).filter((t) => t.status === "running" || t.status === "needs_you").length;

/** How high the bar below is, in pixels. */
export const BAR = 40;
/** Is the bar about a new version there? "Later" puts it away for a day, or until the next start. */
export const useUpdateBar = (): boolean => useUpdateStore((s) => newer(s.state) && s.later !== s.state.version);

/**
 * Under the row at the top, on every side of the app: a new version is ready. It takes a place of
 * its own, as nothing can be drawn over Promptly's page, and it asks right here for the same reason.
 */
export function UpdateBar() {
  const state = useUpdateStore((s) => s.state);
  const there = useUpdateBar();
  const working = useThreadsStore(busy);
  const [going, setGoing] = useState(false);
  const [wrong, setWrong] = useState("");
  if (!there || !newer(state)) return null;
  const byHand = state.stage === "by_hand";
  const stops = `Restarting stops ${working === 1 ? "a chat that is" : `${working} chats that are`} in the middle of something.`;
  const go = async () => {
    setGoing(true);
    setWrong("");
    try {
      await updates()?.install();
      if (byHand) setGoing(false);
    } catch (e) {
      setGoing(false);
      setWrong(errorMessage(e));
    }
  };
  return (
    <div role="status" aria-label="New version" className="relative z-[41] flex shrink-0 items-center gap-2 border-b border-border bg-accent-soft px-3 text-sm text-fg" style={{ height: BAR }}>
      <ArrowUpCircle aria-hidden className="size-4 shrink-0 text-accent-text" />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">Promptly {state.version} is ready.</span>{" "}
        <span className="text-fg-muted">{wrong || (byHand ? "Download it from your server and open it." : working > 0 ? stops : "It takes a few seconds, and everything stays as it is.")}</span>
      </span>
      <Button size="sm" variant="primary" loading={going} onClick={() => void go()}>
        {byHand ? "Get it" : working > 0 ? "Stop and restart" : "Restart now"}
      </Button>
      <Button size="sm" variant="ghost" disabled={going} onClick={() => later(state.version)}>
        Later
      </Button>
    </div>
  );
}

/** Asks before the app closes itself for a new version, and says what that cuts off. */
function RestartDialog({ version, auto, open, onOpenChange }: { version: string; auto: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const working = useThreadsStore(busy);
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

/** In the row at the top once the bar was put away, where the sidebar isn't: leads to the settings, as a question asked here
 *  would open behind Promptly's page. */
export function UpdateHint({ onOpen }: { onOpen: () => void }) {
  const state = useUpdateStore((s) => s.state);
  const bar = useUpdateBar();
  if (bar || !newer(state)) return null;
  return (
    <Button variant="ghost" size="sm" icon={<ArrowUpCircle className="text-accent-text" />} title={`Version ${state.version} is ready`} onClick={onOpen}>
      Update
    </Button>
  );
}

/** At the foot of the sidebar, only while there is a newer version to be had and the bar was put away. */
export function UpdateNotice() {
  const state = useUpdateStore((s) => s.state);
  const bar = useUpdateBar();
  if (bar || !newer(state)) return null;
  return (
    <div className="shrink-0 px-2 pb-2">
      <UpdateButton small className="w-full" />
    </div>
  );
}
