import { WifiOff } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Spinner } from "@/components/ui";
import { isAway } from "@/lib/away";
import { getEngine } from "@/lib/engine";
import { useConnectionStore } from "@/stores/connection";

/** A strip under the top bar while the engine cannot be reached. */
export function ConnectionBanner() {
  const state = useConnectionStore((s) => s.state);
  const everOpened = useConnectionStore((s) => s.everOpened);
  const resyncing = useConnectionStore((s) => s.resyncing);
  const now = useNow(state.status === "closed" && !!state.retryAt);

  if (state.status === "open") {
    if (!resyncing) return null;
    return (
      <div role="status" className="flex h-7 items-center justify-center gap-2 border-b border-border bg-info-soft text-xs text-info-text">
        <Spinner size="xs" label="Catching up" /> Reconnected. Catching up…
      </div>
    );
  }
  if (state.status === "connecting" && !everOpened && state.attempt <= 1) return null;

  const retryIn = state.status === "closed" && state.retryAt ? Math.max(0, Math.ceil((state.retryAt - now) / 1000)) : null;
  return (
    <div
      role="alert"
      className="flex min-h-8 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-warning-border bg-warning-soft px-3 py-1 text-xs text-warning-text"
    >
      <WifiOff className="size-3.5 shrink-0" />
      <span>
        {state.status === "connecting"
          ? isAway() ? "Connecting to your computer…" : "Connecting to the engine…"
          : `${state.reason}${retryIn !== null ? ` Trying again in ${retryIn}s.` : ""}`}
      </span>
      {state.status === "closed" ? (
        <Button size="sm" variant="ghost" className="h-5 text-warning-text" onClick={() => getEngine().connect()}>
          Try now
        </Button>
      ) : null}
    </div>
  );
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [active]);
  return now;
}
