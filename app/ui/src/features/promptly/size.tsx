import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { formatChord, isMac } from "@/lib/keys/chords";
import { getShell, type PpPromptlyState } from "@/lib/shell";

/**
 * How large each side is shown (`sizes.rs`). The engine makes this whole page larger or smaller,
 * also the row at its top; that row is a part of the window, and has the size taken out of it.
 */
export type Sized = keyof NonNullable<PpPromptlyState["sizes"]>;

/** What takes the page's own size out of the row again. */
export const without = (scale: number | null | undefined, dpr: number): number => (scale && dpr > 0 ? scale / dpr : 1);

const onResize = (then: () => void) => {
  window.addEventListener("resize", then);
  return () => window.removeEventListener("resize", then);
};

export function useRowSize(scale: number | null | undefined): number {
  const dpr = useSyncExternalStore(onResize, () => window.devicePixelRatio);
  return without(scale, dpr);
}

/** Ctrl+0 on this page. Plus and minus are the engine's own; it knows no way back to 100%. On a Mac all three
 *  are in the menu at the top of the screen. */
export function useSizeBack(side: Sized | null) {
  useEffect(() => {
    if (!side) return;
    const press = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !e.ctrlKey || e.altKey || e.shiftKey || (e.code !== "Digit0" && e.code !== "Numpad0")) return;
      e.preventDefault();
      void getShell()?.size?.(side);
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, [side]);
}

/** How long it stays after the last change. */
export const STAYS = 2600;

/** Says how large the side is, for a moment after that has changed. Pressed, it is 100% again. */
export function SizeNote({ side, percent }: { side: Sized; percent: number }) {
  const [shown, setShown] = useState(false);
  const [held, setHeld] = useState(false);
  const was = useRef({ side, percent });
  useEffect(() => {
    const had = was.current;
    was.current = { side, percent };
    // Another side has another size: nothing was changed.
    if (had.side !== side) setShown(false);
    else if (had.percent !== percent) setShown(true);
  }, [side, percent]);
  useEffect(() => {
    if (!shown || held) return;
    const t = setTimeout(() => setShown(false), STAYS);
    return () => clearTimeout(t);
  }, [shown, held, percent]);
  const keep = { onPointerEnter: () => setHeld(true), onPointerLeave: () => setHeld(false), onFocus: () => setHeld(true), onBlur: () => setHeld(false) };
  if (!shown) return null;
  return percent === 100 ? (
    <span className="size" role="status">
      100%
    </span>
  ) : (
    <button type="button" className="size" title={`Back to 100% (${formatChord("mod+0").join(isMac ? "" : "+")})`} aria-label={`Shown at ${percent}%. Back to 100%`} onClick={() => (setHeld(false), void getShell()?.size?.(side))} {...keep}>
      {percent}%
    </button>
  );
}
