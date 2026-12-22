import { useEffect, useState } from "react";
import { Button, Dialog, toast } from "@/components/ui";
import { errorMessage } from "@/lib/engine/types";
import type { PpProjectsAway } from "@/lib/shell";
import { promptly } from "./store";

/** It comes up by itself, maybe right under the pointer: a click meant for what was there is no yes. */
const NOT_YET_MS = 1200;

/**
 * "Let this device open your projects?" Asked here, at the computer, once for each device. It
 * stays until it is answered or the device gives up: whoever is let in can steer the agents.
 */
export function DeviceAsk({ asking }: { asking: NonNullable<PpProjectsAway["asking"]> }) {
  const [busy, setBusy] = useState(false);
  const [readable, setReadable] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setReadable(asking.id), NOT_YET_MS);
    return () => clearTimeout(t);
  }, [asking.id]);
  const answer = async (yes: boolean) => {
    setBusy(true);
    try {
      await promptly()?.answerDevice?.(asking.id, yes);
    } catch (e) {
      toast.error("That didn't work", { description: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={() => {}}
      hideClose
      size="sm"
      title={`Let ${asking.name} open your projects?`}
      description="It is signed in to your Promptly account and asks to open the projects on this computer."
      footer={
        <>
          <Button disabled={busy} onClick={() => void answer(false)}>
            Don't allow
          </Button>
          <Button variant="primary" disabled={busy || readable !== asking.id} onClick={() => void answer(true)}>
            Allow
          </Button>
        </>
      }
    >
      <p className="text-sm text-fg-muted">Say yes only if you are opening Projects on that device yourself, and it shows this same code:</p>
      <p className="my-2 font-mono text-xl tracking-widest text-fg">{asking.code}</p>
      <p className="text-sm text-fg-muted">
        It can then read your chats and files here, write to your agents and approve what they ask. You can remove it at any time in Settings, General.
      </p>
    </Dialog>
  );
}
