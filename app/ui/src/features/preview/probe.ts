import { useCallback, useEffect, useRef, useState } from "react";

/** Wait this long for an answer before calling the address silent. */
export const PROBE_TIMEOUT_MS = 3000;
/** While nothing answers, look again this often... */
export const RETRY_EVERY_MS = 2000;
/** ...for this long, then wait for the person to press Retry. */
export const RETRY_FOR_MS = 60_000;

/**
 * Whether something answers at the address. A frame cannot say so across origins, so this
 * asks with a `no-cors` fetch: any answer at all (even an error page) counts, a refused
 * connection or a timeout does not.
 */
export async function probe(url: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    await fetch(url, { mode: "no-cors", cache: "no-store", signal: ctl.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export type Reachability = "checking" | "up" | "down";

/**
 * Probes `url` (when not null) before it is framed, and keeps looking every 2 s for a minute
 * while nothing answers. `retry()` starts over at once.
 */
export function useReachability(url: string | null): { state: Reachability; retry: () => void; giveUp: boolean } {
  const [state, setState] = useState<Reachability>("checking");
  const [giveUp, setGiveUp] = useState(false);
  const [round, setRound] = useState(0);
  const seenRound = useRef(round);

  const retry = useCallback(() => setRound((r) => r + 1), []);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    // A new address starts from "checking"; a retry keeps showing the last answer meanwhile.
    if (seenRound.current === round) setState("checking");
    seenRound.current = round;
    setGiveUp(false);

    const attempt = async () => {
      const ok = await probe(url);
      if (cancelled) return;
      if (ok) {
        setState("up");
        return;
      }
      setState("down");
      if (Date.now() - started + RETRY_EVERY_MS >= RETRY_FOR_MS) {
        setGiveUp(true);
        return;
      }
      timer = setTimeout(() => void attempt(), RETRY_EVERY_MS);
    };
    void attempt();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [url, round]);

  return { state, retry, giveUp };
}
