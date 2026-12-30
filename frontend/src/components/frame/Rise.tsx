import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { isTopLayer, lockScroll, pushLayer, removeLayer, trapTab } from "@/components/shared/overlayStack";
import { usePresence } from "@/components/shared/usePresence";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useKeyboardInset } from "@/hooks/useKeyboardInset";
import { cn } from "@/utils/cn";

import "./frame.css";

/**
 * What rises out of the dock and lies in its place: the box to find and ask
 * in, and all apps. Escape or a press beside it puts it back; Tab stays
 * inside; on a phone it stands on the on-screen keyboard.
 *
 * from  "pill" grows out of the dock's box, "dock" comes up as a whole.
 * at    a selector: the button it opens from. It stands above it, their right
 *       edges in line, and grows out of it. On a phone, or when the button
 *       isn't on the screen, it stands in the middle.
 * dim   darkens the page behind it.
 */
export function Rise({
  open,
  onClose,
  label,
  from = "dock",
  at,
  dim,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  from?: "pill" | "dock";
  at?: string;
  dim?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { mounted, closing } = usePresence(open);
  const phone = useIsMobile();
  const keys = useKeyboardInset();
  const box = useRef<HTMLDivElement>(null);
  const layer = useRef<symbol | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Shows what it last showed while it goes.
  const last = useRef(children);
  if (open) last.current = children;
  // Where the keyboard was: looked at now, because what is inside may take it
  // before the effect below runs.
  const back = useRef<HTMLElement | null>(null);
  const was = useRef(false);
  if (open && !was.current) back.current = document.activeElement as HTMLElement | null;
  was.current = open;

  useEffect(() => {
    if (!open) return;
    const id = pushLayer();
    layer.current = id;
    const unlock = lockScroll();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && isTopLayer(id) && !e.defaultPrevented && !box.current?.contains(e.target as Node | null)) {
        e.preventDefault();
        close.current();
      }
    };
    window.addEventListener("keydown", onKey);
    const raf = requestAnimationFrame(() => {
      const el = box.current;
      if (el && !el.contains(document.activeElement)) (el.querySelector<HTMLElement>("[data-autofocus]") ?? el).focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey);
      unlock();
      removeLayer(id);
      const now = document.activeElement;
      if (!now || now === document.body || box.current?.contains(now)) back.current?.focus?.({ preventScroll: true });
    };
  }, [open]);

  const [spot, setSpot] = useState<{ right: number; bottom: number; x: number } | null>(null);
  useLayoutEffect(() => {
    if (!open || !at || phone) {
      if (open) setSpot(null);
      return;
    }
    const place = () => {
      const button = document.querySelector(at);
      const b = button?.getBoundingClientRect();
      const top = button?.parentElement?.getBoundingClientRect().top;
      const wide = document.documentElement.clientWidth;
      if (!b?.width || b.top >= window.innerHeight) return setSpot(null);
      // Never over the left edge of a narrow window.
      const own = Math.min(640, wide - 24);
      const right = Math.max(12, Math.min(wide - b.right, wide - 12 - own));
      setSpot({ right, bottom: window.innerHeight - Math.min(b.top, top ?? b.top) + 10, x: own - (wide - right - (b.left + b.width / 2)) });
    };
    place();
    // The dock gets wider as apps come in.
    const dock = document.querySelector(at)?.parentElement;
    const seen = dock && typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    if (dock) seen?.observe(dock);
    window.addEventListener("resize", place);
    return () => {
      seen?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open, at, phone]);

  if (!mounted) return null;

  const key = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !layer.current || !isTopLayer(layer.current)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "Tab") trapTab(e.nativeEvent, box.current);
  };

  return createPortal(
    <>
      <div className="rise-veil" data-dim={dim || undefined} data-closing={closing || undefined} onClick={onClose} aria-hidden />
      <div
        ref={box}
        role="dialog"
        aria-modal
        aria-label={label}
        tabIndex={-1}
        onKeyDown={key}
        data-from={spot ? "button" : from}
        data-closing={closing || undefined}
        className={cn("rise", className)}
        style={{ "--keys": `${phone ? keys : 0}px`, ...(spot && { "--right": `${spot.right}px`, "--bottom": `${spot.bottom}px`, "--x": `${spot.x}px` }) } as CSSProperties}
      >
        {last.current}
      </div>
    </>,
    document.body,
  );
}
