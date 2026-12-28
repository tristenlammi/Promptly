import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

/**
 * What a finger or a mouse can do to a tile: tap it, hold it (or right-click)
 * to open it, and drag sideways to dim it. Up and down is left to the page,
 * so it still scrolls.
 */

const HOLD_MS = 480;

export interface Dim {
  /** Where it is now, 0–100. */
  from: () => number;
  live: (v: number) => void;
  end: (v: number) => void;
}

export function usePress({ onTap, onHold, dim, onStart }: { onTap: () => void; onHold?: () => void; dim?: Dim; /** Asked before a drag begins; false: it doesn't. */ onStart?: () => boolean }) {
  const now = useRef({ onTap, onHold, dim, onStart });
  now.current = { onTap, onHold, dim, onStart };
  const drag = useRef<{ id: number; x: number; y: number; w: number; v0: number; v: number; went: boolean; off: boolean; hold: number } | null>(null);
  // A drag or a hold swallows the click that follows it.
  const ate = useRef(false);
  useEffect(() => () => window.clearTimeout(drag.current?.hold), []);

  const stop = () => {
    const d = drag.current;
    drag.current = null;
    if (d) window.clearTimeout(d.hold);
    return d;
  };
  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      ate.current = false;
      stop();
      drag.current = {
        id: e.pointerId, x: e.clientX, y: e.clientY, w: e.currentTarget.getBoundingClientRect().width || 1, v0: now.current.dim?.from() ?? 0, v: 0, went: false, off: false,
        hold: now.current.onHold
          ? window.setTimeout(() => {
              if (!drag.current || drag.current.went) return;
              stop();
              ate.current = true;
              navigator.vibrate?.(12);
              now.current.onHold?.();
            }, HOLD_MS)
          : 0,
      };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.id) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (Math.hypot(dx, dy) > 8) window.clearTimeout(d.hold);
      if (!now.current.dim || d.off) return;
      if (!d.went) {
        if (Math.abs(dx) <= 10 || Math.abs(dx) <= Math.abs(dy)) return;
        if (now.current.onStart?.() === false) {
          d.off = true;
          ate.current = true;
          return;
        }
        d.went = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      d.v = Math.round(Math.min(100, Math.max(1, d.v0 + (dx / d.w) * 110)));
      now.current.dim.live(d.v);
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      if (drag.current?.id !== e.pointerId) return;
      const d = stop();
      if (d?.went) {
        ate.current = true;
        now.current.dim?.end(d.v);
      }
    },
    onPointerCancel: () => {
      const d = stop();
      if (d?.went) now.current.dim?.end(d.v);
    },
    onClick: () => {
      if (ate.current) {
        ate.current = false;
        return;
      }
      now.current.onTap();
    },
    onContextMenu: (e: MouseEvent) => {
      if (!now.current.onHold) return;
      e.preventDefault();
      // (A long press on a phone also asks for a menu, after it already opened.)
      if (ate.current || drag.current?.hold) return;
      now.current.onHold();
    },
  };
}
