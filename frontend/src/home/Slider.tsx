import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

import { cn } from "@/utils/cn";

/**
 * A slider you grab anywhere: along a tile or a sheet (``row``), or standing
 * up (``tall``: a light; ``blind``: one that hangs from the top). It shows
 * where your finger is and sends that when you let go. While it's held, and
 * for a moment after, what the device reports is ignored: a light answers
 * with a burst of in-between levels.
 */

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function Slider({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  unit = "%",
  look = "row",
  colour,
  icon,
  text,
  number = true,
  disabled,
  lit,
  onLive,
  onSet,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  look?: "row" | "tall" | "blind";
  colour?: string;
  icon?: ReactNode;
  text?: string;
  /** Show the number at its end. */
  number?: boolean;
  disabled?: boolean;
  /** Dark marks on a bright fill. */
  lit?: boolean;
  onLive?: (v: number | null) => void;
  onSet: (v: number) => void;
}) {
  const [held, setHeld] = useState<number | null>(null);
  const drag = useRef<{ id: number; x: number; went: boolean } | null>(null);
  const settle = useRef(0);
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => () => window.clearTimeout(settle.current), []);
  const at = held ?? value;
  const tall = look !== "row";
  const part = ((clamp(at, min, max) - min) / (max - min || 1)) * 100;

  const show = (v: number) => {
    window.clearTimeout(settle.current);
    setHeld(v);
    onLive?.(v);
  };
  const send = (v: number) => {
    show(v);
    onSet(v);
    // What was asked for stays until the device has had time to say so itself.
    settle.current = window.setTimeout(() => {
      setHeld(null);
      onLive?.(null);
    }, 2500);
  };
  const where = (e: PointerEvent) => {
    const r = el.current!.getBoundingClientRect();
    let f = tall ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
    if (look === "blind") f = 1 - f;
    f = clamp(f, 0, 1);
    if (f < 0.03) f = 0; // the very end is easy to reach
    return clamp(Math.round((min + f * (max - min)) / step) * step, min, max);
  };
  const key = (e: KeyboardEvent) => {
    const by = Math.max(step, (max - min) / 20);
    const up = look === "blind" ? -by : by; // up is up, for a blind too
    const to: Record<string, number> = { ArrowLeft: at - by, ArrowDown: at - up, ArrowRight: at + by, ArrowUp: at + up, Home: min, End: max };
    if (disabled || !(e.key in to)) return;
    e.preventDefault();
    const v = clamp(Math.round(to[e.key] / step) * step, min, max);
    show(v);
    // Several presses are one change.
    settle.current = window.setTimeout(() => send(v), 350);
  };

  return (
    <div
      ref={el}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-orientation={tall ? "vertical" : undefined}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={at}
      aria-valuetext={`${at}${unit}`}
      aria-disabled={disabled || undefined}
      className={cn("hm-slide", tall && "tall", look === "blind" && "blind", lit && "lit", part <= 0 ? "zero" : part > 74 && part < 98 ? "near" : part < 24 && "low", drag.current?.went && "live")}
      style={{ "--v": `${part}%`, ...(colour ? { "--c": colour } : {}) } as CSSProperties}
      onKeyDown={key}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) return;
        drag.current = { id: e.pointerId, x: e.clientX, went: tall };
        if (tall) {
          e.currentTarget.setPointerCapture?.(e.pointerId);
          show(where(e));
        }
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        if (!d.went) {
          if (Math.abs(e.clientX - d.x) <= 4) return;
          d.went = true;
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }
        show(where(e));
      }}
      onPointerUp={(e) => {
        if (drag.current?.id !== e.pointerId) return;
        drag.current = null;
        send(where(e));
      }}
      onPointerCancel={() => {
        // The page took the finger to scroll: nothing was asked for.
        if (!drag.current) return;
        drag.current = null;
        setHeld(null);
        onLive?.(null);
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <i className="hm-fill" aria-hidden />
      {icon}
      {text !== undefined && <span className="hm-grow">{text}</span>}
      {number && !tall && <span className="hm-num ml-auto">{at}{unit}</span>}
    </div>
  );
}
