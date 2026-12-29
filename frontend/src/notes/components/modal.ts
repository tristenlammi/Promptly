import { useEffect, useRef, type RefObject } from "react";

import { useAsk } from "@/components/ask/state";
import { isTopLayer, lockScroll, pushLayer, removeLayer, trapTab } from "@/components/shared/overlayStack";

import { askingToDelete } from "../actions";
import { escapeTaken, takeEscape } from "./BodyEditor";

/** What is open over the notes has the keyboard: Escape closes it (unless
 *  something on top of it wanted that key), Tab stays inside, and focus goes
 *  back to where it came from. */
export function useModal(box: RefObject<HTMLElement | null>, onEscape: () => void) {
  const escape = useRef(onEscape);
  escape.current = onEscape;
  // Where it was opened from, before anything in here takes the focus.
  const back = useRef<HTMLElement | null>(typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null));
  useEffect(() => {
    const me = pushLayer();
    const unlock = lockScroll();
    const raf = requestAnimationFrame(() => {
      const at = document.activeElement as HTMLElement | null;
      if (!box.current?.contains(at) && !at?.closest("[data-note-pop]")) box.current?.focus({ preventScroll: true });
    });
    const onKey = (e: KeyboardEvent) => {
      if (askingToDelete() || !isTopLayer(me)) return;
      // Ask stands beside an open note and has its own keys.
      if (document.activeElement?.closest("#ask")) {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        takeEscape(e);
        useAsk.getState().setOpen(false);
        box.current?.focus({ preventScroll: true });
        return;
      }
      if (e.key === "Escape") {
        if (escapeTaken(e)) return;
        takeEscape(e);
        escape.current();
      } else if (e.key === "Tab" && !e.defaultPrevented && !(document.activeElement as HTMLElement | null)?.closest("[data-note-pop]")) trapTab(e, box.current);
    };
    window.addEventListener("keydown", onKey);
    const to = back.current;
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey);
      unlock();
      removeLayer(me);
      if (to && document.body.contains(to)) to.focus({ preventScroll: true });
    };
  }, [box]);
}

export const stillPlease = () => typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
