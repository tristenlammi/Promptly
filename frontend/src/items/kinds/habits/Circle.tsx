import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";

import type { TodayHabit } from "@/api/today";

import "./circles.css";
import { Picture } from "./pictures";
import { buzz } from "./util";

/** What a circle draws: a habit on one day, as ``/api/today`` and the page both have it. */
export type CircleData = TodayHabit;

/** One of us, in a habit we do together. I come first. */
export interface Piece {
  name: string;
  you: boolean;
  today: boolean;
}

const ROUND = 289; // 2π × 46

export const shareOf = (c: Pick<CircleData, "done" | "value" | "target" | "type">): number =>
  c.done ? 1 : c.type === "count" || c.type === "duration" ? Math.max(0, Math.min(1, c.value / (c.target || 1))) : 0;

function useSeconds(from: string | null | undefined): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!from) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [from]);
  return from ? Math.max(0, Math.floor((now - Date.parse(from)) / 1000)) : 0;
}

/**
 * A habit as a circle. It fills like water from under the finger, the picture
 * turns white, and where the phone can it buzzes lightly. With ``pieces`` the
 * ring has one piece for each of us, and it fills when everybody has.
 *
 * Without ``onPress`` it only shows. The caller writes down what a press means
 * (``press.tsx``): this only draws.
 */
export function HabitCircle({
  c,
  pieces,
  label,
  onPress,
  onMenu,
  disabled,
  wave,
  className,
}: {
  c: CircleData;
  pieces?: Piece[] | null;
  /** Read out: "Drink water. 3 of 8 glasses". */
  label: string;
  onPress?: (el: HTMLElement) => void;
  /** Right-click, or held. */
  onMenu?: (el: HTMLElement) => void;
  disabled?: boolean;
  /** Its place in the wave when everything's done; null = no wave. */
  wave?: number | null;
  className?: string;
}) {
  const together = pieces && pieces.length > 1 ? pieces : null;
  const full = together ? together.every((p) => p.today) : c.done;
  const seconds = useSeconds(c.timer);
  const share = c.timer ? Math.min(1, (c.value + seconds / 60) / (c.target || 1)) : shareOf(c);

  // A press that doesn't fill it still shows: a drop under the finger.
  const [drops, setDrops] = useState(0);
  // It hops when it changes while you look, not when a page of done things opens.
  const was = useRef({ value: c.value, done: c.done, full });
  const [pops, setPops] = useState(0);
  useEffect(() => {
    const w = was.current;
    if (c.value > w.value || (c.done && !w.done) || (full && !w.full)) setPops((n) => n + 1);
    was.current = { value: c.value, done: c.done, full };
  }, [c.value, c.done, full]);

  const at = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty("--fx", `${((e.clientX - r.left) / r.width) * 100}%`);
    e.currentTarget.style.setProperty("--fy", `${((e.clientY - r.top) / r.height) * 100}%`);
  };

  const inside: ReactNode = (
    <>
      <span className="hc-water" aria-hidden>
        <i />
        {drops > 0 && !full && <span key={drops} className="hc-drop" />}
      </span>
      <svg className="hc-ring" viewBox="0 0 100 100" aria-hidden>
        {together ? (
          together.map((p, i) => {
            const each = ROUND / together.length;
            const gap = Math.min(18, each * 0.45);
            return <circle key={i} className="hc-piece" data-on={p.today || undefined} cx="50" cy="50" r="46" strokeDasharray={`${each - gap} ${ROUND - each + gap}`} strokeDashoffset={-(gap / 2 + i * each)} />;
          })
        ) : (
          <>
            <circle className="hc-track" cx="50" cy="50" r="46" />
            <circle className="hc-part" cx="50" cy="50" r="46" strokeDasharray={ROUND} strokeDashoffset={ROUND * (1 - share)} style={{ opacity: share > 0 ? 1 : 0 }} />
          </>
        )}
      </svg>
      {c.timer ? (
        <span className="hc-time">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
        </span>
      ) : (
        <span className="hc-pic" data-pop={pops > 0 ? 1 + (pops % 2) : undefined}>
          <Picture of={c} />
        </span>
      )}
    </>
  );

  const props = {
    className: `hc${className ? ` ${className}` : ""}`,
    "data-done": full || undefined,
    "data-rest": c.rest || undefined,
    "data-wave": wave !== null && wave !== undefined ? "" : undefined,
    style: { "--hc-own": c.color || "#8A8580", "--wait": `${250 + (wave ?? 0) * 55}ms` } as CSSProperties,
  };
  if (!onPress) return <span {...props} aria-hidden>{inside}</span>;
  return (
    <button
      {...props}
      type="button"
      aria-label={label}
      aria-pressed={c.done}
      disabled={disabled}
      onPointerDown={at}
      onClick={(e) => {
        if (!e.detail) e.currentTarget.style.cssText += ";--fx:50%;--fy:50%"; // by the keyboard
        setDrops((n) => n + 1);
        buzz(10);
        onPress(e.currentTarget);
      }}
      onContextMenu={
        onMenu &&
        ((e) => {
          e.preventDefault();
          onMenu(e.currentTarget);
        })
      }
    >
      {inside}
    </button>
  );
}
