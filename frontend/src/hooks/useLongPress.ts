import { type MouseEvent, type TouchEvent, useRef } from "react";

/** A long press opens the menu; the tap that ends it doesn't open what was held. */
export function useLongPress(run: (held: HTMLElement) => void) {
  const timer = useRef(0);
  const fired = useRef(false);
  const stop = () => window.clearTimeout(timer.current);
  return {
    onTouchStart: (e: TouchEvent) => {
      fired.current = false;
      const t = e.touches[0];
      if (!t) return;
      const held = e.currentTarget as HTMLElement;
      stop();
      timer.current = window.setTimeout(() => {
        fired.current = true;
        run(held);
      }, 500);
    },
    onTouchEnd: stop,
    onTouchCancel: stop,
    onTouchMove: stop,
    onClickCapture: (e: MouseEvent) => {
      if (!fired.current) return;
      fired.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
