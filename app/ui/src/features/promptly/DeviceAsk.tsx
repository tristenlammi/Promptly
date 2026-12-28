import { useEffect, useState } from "react";
import { Button, Dialog, toast } from "@/components/ui";
import { errorMessage } from "@/lib/engine/types";

/** It comes up by itself, maybe right under the pointer: a click meant for what was there is no yes. */
const NOT_YET_MS = 1200;

/**
 * "Let this device open your projects?" Asked once for each device, at this computer or (`at`) for
 * another one. It stays until it is answered or the device gives up: whoever is let in can steer
 * the agents.
 */
export function DeviceAsk({ asking, at, answer: say }: { asking: { id: string; name: string; code: string }; at?: string; answer: (yes: boolean) => Promise<void> | void }) {
  const [busy, setBusy] = useState(false);
  const [readable, setReadable] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setReadable(asking.id), NOT_YET_MS);
    return () => clearTimeout(t);
  }, [asking.id]);
  const answer = async (yes: boolean) => {
    setBusy(true);
    try {
      await say(yes);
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
      description={`Only say yes if it shows this number. It asks at ${at ?? "this computer"}.`}
      footer={
        <>
          <Button disabled={busy} onClick={() => void answer(false)}>
            Not mine
          </Button>
          <Button variant="primary" disabled={busy || readable !== asking.id} onClick={() => void answer(true)}>
            Let it in
          </Button>
        </>
      }
    >
      <p className="my-3 text-center font-mono text-3xl font-semibold tracking-[0.14em] text-fg">{asking.code}</p>
      <p className="text-sm text-fg-subtle">A yes counts at all your computers: it can then read your chats and files there and tell your agents what to do. You can take it back in Settings, General.</p>
    </Dialog>
  );
}
