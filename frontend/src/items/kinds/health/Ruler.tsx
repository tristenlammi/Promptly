import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from "react";

import { prefersReducedMotion } from "@/components/shared/usePresence";

/** How far apart two marks are. */
const PX = 9;

/** The lightest tick a phone can give; a firmer one at a whole number. */
function click(firm: boolean): void {
  try {
    navigator.vibrate?.(firm ? 9 : 4);
  } catch {
    // not here
  }
}

/**
 * A ruler that slides under a needle. The sliding is the browser's own
 * scrolling, so it runs on and comes to rest as everything else on the phone
 * does. A mouse can drag it, arrow keys step it, and a screen reader hears a
 * slider with its value in words.
 */
export function Ruler({ value, onChange, min, max, step, big = 10, label, says }: { value: number; onChange: (v: number) => void; min: number; max: number; step: number; big?: number; label: string; says: (v: number) => string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // The scale starts at a long mark, so that the numbers stand under them.
  const first = Math.floor(min / step / big) * big;
  const count = Math.ceil(max / step) - first;
  const at = Math.round(value / step) - first;
  const now = useRef({ at, felt: 0 });
  now.current.at = at;
  const drag = useRef<{ x: number; left: number; moved: boolean; v: number; t: number; lastX: number } | null>(null);
  const rest = useRef(0);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const look = () => setWidth(el.clientWidth);
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Typed or stepped with a key: the ruler goes there. Its own sliding is there already.
  useLayoutEffect(() => {
    const el = box.current;
    if (el && width && Math.round(el.scrollLeft / PX) !== at) el.scrollLeft = at * PX;
  }, [at, width]);
  useEffect(() => () => window.clearTimeout(rest.current), []);

  const slide = (left: number) => box.current?.scrollTo({ left, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  const settle = () => {
    const el = box.current;
    if (!el || drag.current) return;
    const to = Math.round(el.scrollLeft / PX) * PX;
    if (Math.abs(el.scrollLeft - to) > 0.6) slide(to);
  };
  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    const i = Math.max(Math.ceil(min / step) - first, Math.min(count, Math.round(el.scrollLeft / PX)));
    if (i !== now.current.at) {
      now.current.at = i;
      const t = performance.now();
      const whole = (i + first) % big === 0;
      if (whole || t - now.current.felt > 28) {
        now.current.felt = t;
        click(whole);
      }
      onChange(Number(((i + first) * step).toFixed(4)));
    }
    window.clearTimeout(rest.current);
    rest.current = window.setTimeout(settle, 110);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: big, PageDown: -big }[e.key];
    if (!by) return;
    e.preventDefault();
    const v = Number(((at + first + by) * step).toFixed(4));
    if (v >= min && v <= max) onChange(v);
  };
  // A finger scrolls by itself. A mouse takes hold of it here.
  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || e.button || !box.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, left: box.current.scrollLeft, moved: false, v: 0, t: e.timeStamp, lastX: e.clientX };
  };
  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || !box.current) return;
    if (Math.abs(e.clientX - d.x) > 3) d.moved = true;
    const dt = Math.max(1, e.timeStamp - d.t);
    d.v = 0.7 * d.v + 0.3 * ((d.lastX - e.clientX) / dt);
    d.t = e.timeStamp;
    d.lastX = e.clientX;
    box.current.scrollLeft = d.left - (e.clientX - d.x);
  };
  const onPointerUp = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const el = box.current;
    drag.current = null;
    if (!d || !el) return;
    // Let go in mid-swing it runs on a little; a click brings that mark under the needle.
    const on = d.moved ? (e.timeStamp - d.t < 60 ? d.v * 160 : 0) : e.clientX - (el.getBoundingClientRect().left + width / 2);
    slide(Math.round((el.scrollLeft + on) / PX) * PX);
  };

  const labels: number[] = [];
  const reach = Math.ceil(width / 2 / PX) + big * 3;
  for (let i = Math.max(0, Math.ceil((at - reach) / big) * big); i <= Math.min(count, at + reach); i += big) labels.push(i);

  return (
    <div
      className="he-ruler"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={says(value)}
      onKeyDown={onKeyDown}
    >
      <div ref={box} className="he-ruler-track" tabIndex={-1} onScroll={onScroll} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => (drag.current = null)}>
        <div style={{ width: count * PX + width }}>
          <div className="he-ruler-marks" style={{ left: width / 2 - 1, width: count * PX + 2, "--big": `${big * PX}px`, "--mid": `${(big / 2) * PX}px` } as React.CSSProperties} />
          {labels.map((i) => (
            <span key={i} style={{ left: width / 2 + i * PX }}>
              {Number(((i + first) * step).toFixed(2)).toLocaleString()}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
