import { X } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useIsMobile } from "@/hooks/useIsMobile";
import { useKeyboardInset } from "@/hooks/useKeyboardInset";
import { cn } from "@/utils/cn";

import { IconButton } from "./IconButton";
import { isTopLayer, lockScroll, pushLayer, removeLayer, trapTab } from "./overlayStack";
import { usePresence } from "./usePresence";

/**
 * THE dialog: one task over the page. In the middle on a computer, from the
 * bottom on a phone; the same call for both.
 *
 *   <Dialog open={open} onClose={close} title="New event"
 *     footer={<><Button variant="ghost" onClick={close}>Cancel</Button>
 *              <Button variant="primary" onClick={save}>Save</Button></>}>
 *     …
 *   </Dialog>
 *
 * - Escape closes the one on top only. Tab stays inside. A click beside it
 *   closes it, and on a phone so does pulling it down.
 * - Opening moves the keyboard in: to what has ``data-autofocus`` (or took it
 *   with autoFocus), else to the first field on a computer, else to the
 *   dialog. On a phone never to a field by itself: the keyboard would jump
 *   up. Closing gives it back to what opened it.
 * - It stays for a moment to play its way out, showing what it last showed.
 * - On a phone it stands on top of the on-screen keyboard.
 *
 * size         how wide on a computer: "sm" to ask, "md", "lg", "full".
 * dismissible  false: only a button closes it (a form that mustn't get lost).
 * label        its name where there is no title, or the title is more than words.
 *
 * To ask yes or no use ``confirm()``, for one line of text ``promptText()``.
 */
export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  description?: ReactNode;
  label?: string;
  children?: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "full";
  dismissible?: boolean;
  /** A Tailwind max-width in place of ``size``. */
  widthClass?: string;
  /** "top" for what can be asked from anywhere, "low" for pages that lay other things over it. */
  layer?: "low" | "normal" | "top";
}

const WIDTH = { sm: "max-w-[400px]", md: "max-w-lg", lg: "max-w-2xl", full: "max-w-4xl" };
const LAYER = { low: "z-50", normal: "z-[70]", top: "z-[90]" };
const FIELDS = "input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled)";

export function Dialog(props: DialogProps) {
  const { open, onClose, dismissible = true, layer = "normal" } = props;
  // While it closes it keeps showing what it last showed: callers often clear
  // what the children read in the same breath as closing.
  const lastOpen = useRef(props);
  if (open) lastOpen.current = props;
  const { title, description, label, children, footer, size = "md", widthClass } = open ? props : lastOpen.current;

  const phone = useIsMobile();
  const { mounted, closing } = usePresence(open, phone ? 210 : 130);
  const covered = useKeyboardInset();
  const titleId = useId();
  const textId = useId();
  const box = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const me = useRef<symbol | null>(null);

  // Read through refs: a parent that makes a new ``onClose`` every time must
  // not make it open anew (the keyboard would jump back to the first field).
  const now = useRef({ onClose, dismissible, phone });
  now.current = { onClose, dismissible, phone };

  // Where the keyboard was, caught in the render that opens it: React's
  // autoFocus inside has moved it by the time an effect runs.
  const back = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && typeof document !== "undefined") back.current = document.activeElement as HTMLElement | null;
  wasOpen.current = open;

  const [drag, setDrag] = useState(0);
  const [dragging, setDragging] = useState(false);
  const from = useRef<{ y: number; t: number } | null>(null);

  const key = (e: KeyboardEvent | ReactKeyboardEvent) => {
    if (!me.current || !isTopLayer(me.current) || e.defaultPrevented) return;
    if (e.key === "Escape") {
      // Not for what lies under it.
      e.preventDefault();
      e.stopPropagation();
      if (now.current.dismissible) now.current.onClose();
    } else if (e.key === "Tab") trapTab("nativeEvent" in e ? e.nativeEvent : e, box.current);
  };
  const keyRef = useRef(key);
  keyRef.current = key;

  useEffect(() => {
    if (!open) return;
    const id = pushLayer();
    me.current = id;
    const unlock = lockScroll();
    setDrag(0);
    // Keys pressed inside come through onKeyDown below, after whatever is in
    // the dialog has had them (a picker that closes its own list). This is for
    // when the keyboard is nowhere, or still behind it.
    const outside = (e: KeyboardEvent) => {
      if (!root.current?.contains(e.target as Node | null)) keyRef.current(e);
    };
    window.addEventListener("keydown", outside, true);
    const raf = requestAnimationFrame(() => {
      const el = box.current;
      if (!el || el.contains(document.activeElement)) return;
      const to = el.querySelector<HTMLElement>("[data-autofocus]") ?? (now.current.phone ? null : el.querySelector<HTMLElement>(FIELDS)) ?? el;
      to.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", outside, true);
      unlock();
      removeLayer(id);
      me.current = null;
      back.current?.focus?.();
    };
  }, [open]);

  if (!mounted) return null;

  const letGo = (e: ReactPointerEvent) => {
    const start = from.current;
    from.current = null;
    setDragging(false);
    if (!start) return;
    const dy = Math.max(0, e.clientY - start.y);
    const speed = dy / Math.max(1, performance.now() - start.t); // px per ms
    // Far enough, or a quick flick: it leaves from where the finger let go.
    if (dismissible && (dy > 110 || (dy > 30 && speed > 0.6))) {
      setDrag(dy);
      onClose();
    } else setDrag(0);
  };
  const pull = phone
    ? {
        onPointerDown: (e: ReactPointerEvent) => {
          if ((e.target as HTMLElement).closest("button, a, input")) return;
          from.current = { y: e.clientY, t: performance.now() };
          setDragging(true);
          e.currentTarget.setPointerCapture?.(e.pointerId);
        },
        onPointerMove: (e: ReactPointerEvent) => {
          if (from.current) setDrag(Math.max(0, e.clientY - from.current.y));
        },
        onPointerUp: letGo,
        onPointerCancel: () => {
          from.current = null;
          setDragging(false);
          setDrag(0);
        },
      }
    : {};

  let style: CSSProperties | undefined;
  if (phone && closing) style = { "--sheet-from": `${drag}px` } as CSSProperties;
  else if (phone && drag > 0) style = { transform: `translateY(${drag}px)` };

  return createPortal(
    // Clicks and keys stay here: React would hand them on to the card or row
    // that this was opened from.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      ref={root}
      onKeyDown={key}
      onClick={(e) => e.stopPropagation()}
      style={phone && covered ? { paddingBottom: covered } : undefined}
      className={cn("fixed inset-0 flex justify-center", phone ? "items-end" : "items-center p-6", LAYER[layer], closing && "pointer-events-none")}
    >
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events */}
      <div data-veil="" className={cn("ui-veil", closing ? "motion-fade-out" : "motion-fade-in")} onClick={dismissible ? onClose : undefined} />
      <div
        ref={box}
        role="dialog"
        tabIndex={-1}
        aria-modal={closing ? undefined : "true"}
        aria-hidden={closing || undefined}
        aria-labelledby={title && !label ? titleId : undefined}
        aria-label={label}
        aria-describedby={description ? textId : undefined}
        data-sheet={phone || undefined}
        data-tall={size === "full" || undefined}
        data-settling={!dragging || undefined}
        style={style}
        className={cn("ui-dlg", !phone && (widthClass ?? WIDTH[size]), phone ? (closing ? "motion-sheet-out" : "motion-sheet-in") : closing ? "motion-dialog-out" : "motion-dialog-in")}
      >
        {phone && <div aria-hidden className="ui-dlg-handle" {...pull} />}
        {(title || !phone) && (
          <div className="ui-dlg-head" {...pull}>
            <div className="min-w-0 flex-1 py-1">
              {title && (
                <h2 id={titleId} className="ui-dlg-title">
                  {title}
                </h2>
              )}
              {description && (
                <p id={textId} className="ui-small mt-0.5">
                  {description}
                </p>
              )}
            </div>
            <IconButton label="Close" icon={X} tooltip={false} onClick={onClose} data-sheet-close="" />
          </div>
        )}
        {children !== undefined && children !== null && <div className="ui-dlg-body promptly-scroll">{children}</div>}
        {footer && <div className="ui-dlg-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
