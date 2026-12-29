// The check-up runs by itself: soon after opening, when something changes, and at most once a day
// for leaks. Everything it finds stays on this device.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { type CheckNote, checkUp, countsOf, EMPTY_CHECK, type Finding, toChange } from "../core/checkup";
import type { VaultClient } from "../core/vault";
import type { Platform } from "./platform";

export type CheckState = {
  /** Worst first. Null until the first look is done. */
  list: Finding[] | null;
  /** When leaks were last asked about, on this device. */
  at: string | null;
  running: { done: number; total: number } | null;
  /** The server's leak check is off or couldn't be reached. */
  noLeaks: boolean;
  run: (full?: boolean) => Promise<void>;
};

const NOTE = "check";

export function useCheckUp(platform: Platform, vault: VaultClient, version: number, healthOptIn: boolean, leaks: boolean): CheckState {
  const [note, setNote] = useState<CheckNote | null>(null);
  const [running, setRunning] = useState<CheckState["running"]>(null);
  const [noLeaks, setNoLeaks] = useState(false);
  const busy = useRef(false);
  const again = useRef(false);
  const held = useRef<CheckNote>(EMPTY_CHECK);
  const told = useRef("");

  const run = useCallback(
    async (full = false) => {
      if (busy.current) {
        again.current = true;
        return;
      }
      busy.current = true;
      try {
        let failed = false;
        const range = (p: string) =>
          platform.api.breachRange(p).catch((e) => {
            failed = true;
            throw e;
          });
        const next = await checkUp(vault.allItems(), held.current, {
          range: leaks ? range : undefined,
          full,
          onProgress: (done, total) => {
            // Locked: not one more password is looked at.
            if (!vault.unlocked) throw new Error("locked");
            if (full) setRunning({ done, total });
          },
          keep: (sofar) => void vault.putNote(NOTE, (held.current = sofar)).catch(() => undefined),
        });
        if (!vault.unlocked) return;
        held.current = next;
        setNote(next);
        setNoLeaks(failed);
        await vault.putNote(NOTE, next);
      } catch {
        /* locked meanwhile */
      } finally {
        setRunning(null);
        busy.current = false;
        if (again.current && vault.unlocked) {
          again.current = false;
          void run();
        }
      }
    },
    [platform, vault, leaks],
  );

  useEffect(() => {
    let live = true;
    void vault
      .getNote<CheckNote>(NOTE)
      .catch(() => null)
      .then((n) => {
        if (!live) return;
        if (n?.v === 1) held.current = n;
        if (n?.v === 1) setNote(n);
      });
    return () => {
      live = false;
    };
  }, [vault]);

  // A moment after opening or a change, so it's never in the way of finding and copying.
  useEffect(() => {
    const t = setTimeout(() => vault.unlocked && void run(), version ? 1500 : 2500);
    return () => clearTimeout(t);
  }, [vault, version, run]);

  const open = vault.unlocked;
  const list = useMemo(() => {
    void version;
    return note && open ? toChange(vault.allItems(), note) : null;
  }, [note, open, vault, version]);

  // Counts only, for Today, for whoever turned that on.
  const counts = list && healthOptIn ? JSON.stringify(countsOf(list)) : "";
  useEffect(() => {
    if (!counts || counts === told.current) return;
    told.current = counts;
    void platform.api.putHealth(JSON.parse(counts)).catch(() => undefined);
  }, [counts, platform]);

  return { list, at: note?.at ?? null, running, noLeaks, run };
}
