import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";

import type { HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { stepTemp } from "./kinds";

/** The temperature that's asked for: a ruler to slide, and warmer and cooler on a tile. */

const PX = 32; // a degree on the ruler

/**
 * Taps add up and are sent once you stop (so five taps are one change,
 * counted from where you are and not from what the device last said), and
 * the number you asked for stays until the device agrees.
 */
export function useTarget(e: HomeEntity, onSet: (v: number) => void) {
  const now = e.x?.target;
  const [asked, setAsked] = useState<number | null>(null);
  const timer = useRef(0);
  const set = useRef(onSet);
  set.current = onSet;
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (asked !== null && now === asked) setAsked(null);
  }, [now, asked]);
  const shown = asked ?? now;
  const to = (v: number, wait = 700) => {
    if (v === shown && wait > 0) return;
    setAsked(v);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      set.current(v);
      timer.current = window.setTimeout(() => setAsked(null), 6000);
    }, wait);
  };
  return { shown, to, nudge: (dir: 1 | -1) => typeof shown === "number" && to(stepTemp(e.x ?? {}, shown, dir)) };
}

export const degrees = (t: number) => `${Math.round(t * 10) / 10}`;

export function Ruler({ e, disabled, onSet }: { e: HomeEntity; disabled?: boolean; onSet: (v: number) => void }) {
  const x = e.x ?? {};
  const { shown, to, nudge } = useTarget(e, onSet);
  const [slid, setSlid] = useState<number | null>(null);
  const drag = useRef<{ id: number; x: number; from: number; went: boolean } | null>(null);
  if (typeof shown !== "number") return null;
  const [lo, hi] = [x.min ?? 16, x.max ?? 30];
  const step = x.step && x.step > 0 ? x.step : 0.5;
  const at = slid ?? shown;
  const clamp = (v: number) => Math.min(hi, Math.max(lo, v));
  const mark = (v: number) => clamp(Math.round(v / step) * step);
  const marks: number[] = [];
  for (let t = Math.ceil(lo); t <= hi; t += 0.5) marks.push(t);

  const onKey = (ev: KeyboardEvent) => {
    const dir = ({ ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 } as const)[ev.key as "ArrowLeft"];
    if (!dir || disabled) return;
    ev.preventDefault();
    nudge(dir);
  };
  const move = (ev: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== ev.pointerId) return;
    const dx = ev.clientX - d.x;
    if (!d.went) {
      if (Math.abs(dx) <= 4) return;
      d.went = true;
      ev.currentTarget.setPointerCapture?.(ev.pointerId);
    }
    const v = clamp(d.from - dx / PX);
    if (mark(v) !== mark(at)) navigator.vibrate?.(4);
    setSlid(v);
  };
  const end = (keep: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (d?.went && slid !== null && keep) to(mark(slid), 0);
    setSlid(null);
  };
  return (
    <div className="hm-therm">
      <div className="big" aria-hidden>{degrees(mark(at))}<sup>°</sup></div>
      {typeof x.cur === "number" && <p className="hm-muted mt-1.5">{degrees(x.cur)}° inside now{typeof x.hum === "number" ? `, ${Math.round(x.hum)}% humidity` : ""}</p>}
      <div
        className={cn("hm-ruler", disabled && "opacity-50")}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label="Set the temperature"
        aria-valuemin={lo}
        aria-valuemax={hi}
        aria-valuenow={mark(at)}
        aria-valuetext={`${degrees(mark(at))} degrees`}
        aria-disabled={disabled || undefined}
        onKeyDown={onKey}
        onPointerDown={(ev) => {
          if (!disabled && ev.button === 0) drag.current = { id: ev.pointerId, x: ev.clientX, from: shown, went: false };
        }}
        onPointerMove={move}
        onPointerUp={() => end(true)}
        onPointerCancel={() => end(false)}
      >
        <div className="in" style={{ "--tx": `${-(at - lo) * PX}px`, transition: slid !== null ? "none" : undefined } as CSSProperties} aria-hidden>
          {marks.map((t) => (
            <span key={t} style={{ position: "static", margin: 0 }}>
              <i className={cn(t % 1 !== 0 && "half")} style={{ left: (t - lo) * PX }} />
              {t % 1 === 0 && <span style={{ left: (t - lo) * PX }}>{t}</span>}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
