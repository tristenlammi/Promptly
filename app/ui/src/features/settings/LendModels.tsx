import { useState } from "react";
import { Button, Switch, toast } from "@/components/ui";
import { promptly, usePromptlyStore, useProjectsOn } from "@/features/promptly";
import { errorMessage } from "@/lib/engine/types";
import type { PpLend } from "@/lib/shell";
import { Booking } from "./Booking";
import { ProjectsAway } from "./ProjectsAway";
import { Row } from "./ui";

/** What the person should know of an agent before lending it, when its maker says something. */
const NOTES: Record<string, string> = {
  antigravity: "Google's terms say Antigravity may not be used as a relay for its models in other software. Chatting with it from Promptly comes close to that, and Google can suspend an account's access to Antigravity over it. So it stays off until you turn it on.",
};

function standing(lend: PpLend): string {
  switch (lend.state) {
    case "asking":
      return `Waiting for your yes on the Promptly side. It shows the code ${lend.code}.`;
    case "connecting":
      return "Connecting…";
    case "on":
      return `On, for ${lend.username ?? "your account"}. What is turned on below is there in Promptly on any device, while this computer is on and this app is running.`;
    case "away":
      return "Your Promptly server does not answer right now. This app keeps trying.";
    default:
      return lend.ended ?? "Use the agents on this computer, with your own subscriptions, in Promptly on your phone and your other computers. In a chat there they can use Promptly's own tools, such as web search, and nothing on this computer: no files, no commands.";
  }
}

/** This computer's link to the person's own Promptly account: the models it lends, and its projects. */
export function LendModels() {
  const lend = usePromptlyStore((s) => s.state?.lend);
  const [busy, setBusy] = useState(false);
  const shell = promptly();
  const on = useProjectsOn();
  if (!lend || !shell?.lend) return null;

  const run = async (what: () => Promise<void> | undefined) => {
    setBusy(true);
    try {
      await what();
    } catch (e) {
      toast.error("That didn't work", { description: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const off = lend.state === "off";
  return (
    <>
      <Row label="Connect this computer to your Promptly account" hint={standing(lend)}>
        <Button disabled={busy} onClick={() => void run(() => (off ? shell.lend?.() : shell.lendEnd?.()))}>
          {off ? "Connect" : lend.state === "asking" ? "Cancel" : "Disconnect"}
        </Button>
      </Row>
      {lend.agents.map((a) => (
        <Row key={a.id} label={`${a.name} in Promptly`} hint={[!a.ready && "Not signed in, or not working at the moment.", NOTES[a.id]].filter(Boolean).join(" ") || undefined}>
          <Switch aria-label={`${a.name} in Promptly`} checked={a.on} onChange={(on) => void run(() => shell.lendAgent?.(a.id, on))} />
        </Row>
      ))}
      {lend.projects && !off && on ? <ProjectsAway projects={lend.projects} run={run} /> : null}
      {lend.booking?.can ? <Booking booking={lend.booking} link={lend.state} run={run} busy={busy} /> : null}
    </>
  );
}
