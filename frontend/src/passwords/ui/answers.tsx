// What the bar at the bottom says, and the clipboard behind it. It lives above the vault itself,
// so what was copied is still cleared after a lock.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Clip, type ClipState } from "../core/clip";
import type { Offer } from "./kit";
import type { Platform } from "./platform";
import { Pill, type Say } from "./Pill";

export type Answers = {
  toast: (text: string, kind?: "ok" | "err", offer?: Offer) => void;
  copy: (text: string, what: string, seconds: number | null, offer?: Offer) => Promise<boolean>;
  /** The offer goes when the vault locks: it would need what's locked away. */
  locked: () => void;
  bar: (above: boolean) => ReactNode;
};

export function useAnswers(platform: Platform): Answers {
  const [say, setSay] = useState<Say | null>(null);
  const [clip, setClip] = useState<ClipState | null>(null);
  const [offer, setOffer] = useState<Offer | undefined>();
  const sayTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const id = useRef(0);
  const board = useMemo(
    () =>
      new Clip(
        {
          write: (t, s) => platform.copy(t, s),
          clear: async () => platform.clearClipboard?.(),
          read: platform.readClipboard,
          // The extension and the Windows app do it from their background, in front or not.
          inFront: platform.kind === "web" ? () => document.hasFocus() : undefined,
        },
        setClip,
      ),
    [platform],
  );

  // Clearing can only happen while the page is in front, so the first moment it is again.
  useEffect(() => {
    const back = () => document.visibilityState !== "hidden" && setTimeout(() => void board.again(), 60);
    // Something the person copied themselves on this page stays theirs.
    const own = (e: ClipboardEvent) => e.isTrusted && !!String(getSelection() ?? "") && board.replaced();
    // Closing the page is the last chance. It may be refused; nothing can be said by then.
    const last = () => board.waiting && void platform.clearClipboard?.().catch(() => undefined);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    document.addEventListener("copy", own);
    window.addEventListener("pagehide", last);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
      document.removeEventListener("copy", own);
      window.removeEventListener("pagehide", last);
    };
  }, [board, platform]);

  // How long each thing stays.
  useEffect(() => {
    if (clipTimer.current) clearTimeout(clipTimer.current);
    if (!clip || clip.step === "stuck") return;
    if (clip.step === "replaced") return board.dismiss();
    if (clip.step === "held" && clip.until !== null) return;
    clipTimer.current = setTimeout(() => board.dismiss(), clip.step === "held" ? (offer ? 12_000 : 2600) : 2600);
  }, [clip, offer, board]);

  const toast = useCallback<Answers["toast"]>((text, kind = "ok", o) => {
    setSay({ id: ++id.current, text, kind, offer: o });
    if (sayTimer.current) clearTimeout(sayTimer.current);
    sayTimer.current = setTimeout(() => setSay(null), o ? 7000 : kind === "err" ? 5000 : 2600);
  }, []);

  const copy = useCallback<Answers["copy"]>(
    async (text, what, seconds, o) => {
      try {
        await board.copy(text, what, seconds);
      } catch {
        toast("Your browser wouldn't copy that", "err");
        return false;
      }
      setSay(null);
      setOffer(o);
      return true;
    },
    [board, toast],
  );

  const locked = useCallback(() => {
    setOffer(undefined);
    setSay(null);
  }, []);

  const bar = (above: boolean) => <Pill say={say} clip={clip} offer={offer} above={above} onClear={() => void board.clear()} onDone={() => setSay(null)} />;
  return { toast, copy, locked, bar };
}
