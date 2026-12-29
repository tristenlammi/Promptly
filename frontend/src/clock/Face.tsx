/**
 * The living clock. Around it, each running timer is an arc from the minute
 * hand to where that hand will be when it rings. Pull the handle, or the edge,
 * round to wind up a new one (with the keyboard: arrows, then Enter).
 *
 * React draws the parts; where they are is set by hand on every frame, so a
 * moving second hand never renders the page.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { angle, arc, FACE, hands, HOUR, MIDDLE, onCircle, RING, RING_STEP, RINGS, SIZE, Winding } from "./dial";
import { isOver, leftOf, type Timer } from "./store";
import { length } from "./words";

/** The colours of the arcs, and of the dots in the list. */
export const TONES = ["var(--accent)", "var(--text)", "#8A8178", "#B9AFA5"];

const TICKS = Array.from({ length: 60 }, (_x, i) => {
  const hour = i % 5 === 0;
  const [x1, y1] = onCircle(i * 6, hour ? 117 : 122);
  const [x2, y2] = onCircle(i * 6, 127);
  return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={hour ? 2.5 : 1.5} opacity={hour ? 0.75 : 0.2} />;
});

const turn = (deg: number) => `rotate(${deg.toFixed(3)} ${MIDDLE} ${MIDDLE})`;
/** What part of a ring is drawn, from where it starts. */
const dash = (sweep: number) => (sweep >= 360 ? "360 0" : `${Math.max(0, sweep).toFixed(3)} 720`);
const ease = (x: number) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;

export function Face({ timers, tones, alarmAt, says, onWind, onSet }: {
  timers: Timer[];
  tones: Record<string, number>;
  alarmAt: number | null;
  says: string;
  /** Minutes while it's being wound, then null. */
  onWind: (minutes: number | null) => void;
  /** Gives back the new timer's id. */
  onSet: (minutes: number) => string;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const grip = useRef<HTMLDivElement>(null);
  const shown = timers.filter((t) => !isOver(t, Date.now())).sort((a, b) => leftOf(a, Date.now()) - leftOf(b, Date.now())).slice(0, RINGS);
  // How far each arc has grown, and which ring it's on.
  const coming = useRef(new Map<string, { born: number; ring: number }>());
  const wind = useRef<Winding | null>(null);
  const wound = useRef<string | null>(null);
  const opened = useRef(Date.now());
  const [keys, setKeys] = useState(0);
  const [focus, setFocus] = useState(false);
  const last = useRef(0);
  const still = useRef(false);

  const draw = (now: number) => {
    const box = svg.current;
    if (!box) return;
    const at = (name: string) => box.querySelector<SVGElement>(`[data-at="${name}"]`);
    const h = hands(now);
    const dt = Math.min(100, now - last.current);
    last.current = now;
    at("hour")?.setAttribute("transform", turn(h.hour));
    at("minute")?.setAttribute("transform", turn(h.minute));
    // Stepping, a second hand stands on the second.
    at("second")?.setAttribute("transform", turn(still.current ? Math.round(h.second / 6) * 6 : h.second));
    shown.forEach((t, i) => {
      const g = at(t.id);
      if (!g) return;
      // Done: nothing left to go round.
      g.style.display = t.left === null && t.ends <= now ? "none" : "";
      let c = coming.current.get(t.id);
      // One just wound up is already where the finger left it.
      if (!c) coming.current.set(t.id, (c = { born: t.id === wound.current || still.current ? 0 : now, ring: i }));
      c.ring = still.current || Math.abs(i - c.ring) < 0.01 ? i : c.ring + (i - c.ring) * (1 - Math.exp(-dt / 70));
      const grown = ease((now - c.born) / (c.born - opened.current < 500 ? 800 : 450));
      const a = arc(leftOf(t, now));
      g.setAttribute("transform", turn(h.minute - 90));
      const [whole, part] = g.children;
      for (const x of [whole, part]) x.setAttribute("r", (RING + c.ring * RING_STEP).toFixed(2));
      // Over an hour: once round, faintly, for the hours, and the rest on top.
      whole.setAttribute("stroke-dasharray", dash(a.hours ? 360 * grown : 0));
      whole.setAttribute("opacity", a.hours ? "0.22" : "0");
      part.setAttribute("stroke-dasharray", dash(Math.max(0.5, a.sweep) * grown));
    });
    for (const id of coming.current.keys()) if (!shown.some((t) => t.id === id)) coming.current.delete(id);
    const w = wind.current?.turned ?? 0;
    const drawing = at("wind");
    if (drawing) {
      drawing.setAttribute("transform", turn(h.minute - 90));
      const [whole, part, wedge] = drawing.children;
      const round = w % 360;
      whole.setAttribute("opacity", w >= 360 ? "0.3" : "0");
      part.setAttribute("opacity", w ? "1" : "0");
      part.setAttribute("stroke-dasharray", dash(Math.max(0.5, round)));
      const [x, y] = onCircle(round + 90, 127);
      wedge.setAttribute("d", w >= 360 ? `M${MIDDLE - 127} ${MIDDLE}a127 127 0 1 0 254 0a127 127 0 1 0-254 0` : w ? `M${MIDDLE} ${MIDDLE}L${MIDDLE + 127} ${MIDDLE}A127 127 0 ${round > 180 ? 1 : 0} 1 ${x} ${y}Z` : "");
    }
    const [x, y] = onCircle(h.minute + w, RING);
    at("knob")?.setAttribute("transform", `translate(${x.toFixed(2)} ${y.toFixed(2)})`);
    if (grip.current) {
      grip.current.style.left = `${((x / SIZE) * 100).toFixed(2)}%`;
      grip.current.style.top = `${((y / SIZE) * 100).toFixed(2)}%`;
    }
  };
  const drawing = useRef(draw);
  drawing.current = draw;
  useLayoutEffect(() => drawing.current(Date.now()));

  useEffect(() => {
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
    const step = () => {
      const now = Date.now();
      still.current = calm.matches;
      // Half of the frames are enough for a hand that takes a minute to go round.
      if (still.current || wind.current || now - last.current > 28) drawing.current(now);
      if (still.current) timer = setTimeout(step, 1000 - (Date.now() % 1000));
      else frame = requestAnimationFrame(step);
    };
    const go = () => {
      stop();
      if (document.visibilityState === "visible") step();
    };
    go();
    document.addEventListener("visibilitychange", go);
    calm.addEventListener("change", go);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", go);
      calm.removeEventListener("change", go);
    };
  }, []);

  const show = (w: Winding | null) => {
    wind.current = w;
    svg.current?.toggleAttribute("data-wind", !!w);
    onWind(w ? w.minutes : null);
    drawing.current(Date.now());
  };
  const set = (minutes: number) => {
    if (minutes > 0) wound.current = onSet(minutes);
  };

  /* A finger (or the mouse), on the edge only. Up and down there scrolls the
     page (``touch-action``), except on the handle. Browsers don't heed
     ``touch-action`` on the parts of an svg, so these are the boxes around it. */
  const down = useRef<{ id: number; x: number; y: number; from: number } | null>(null);
  const where = (e: React.PointerEvent) => angle(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
  const pull = {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary) return;
      const box = e.currentTarget.getBoundingClientRect();
      const far = (Math.hypot(e.clientX - box.left - box.width / 2, e.clientY - box.top - box.height / 2) / box.width) * SIZE;
      if (e.target !== grip.current && (far < 128 || far > 186)) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      down.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: where(e) };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const d = down.current;
      if (d?.id !== e.pointerId) return;
      // A tap sets nothing: only a finger that moves winds.
      if (!wind.current && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
      const w = wind.current ?? new Winding(hands(Date.now()).minute, d.from);
      const was = w.minutes;
      w.to(where(e));
      if (e.pointerType === "touch" && w.minutes !== was) navigator.vibrate?.(w.minutes % 5 ? 4 : 10);
      show(w);
    },
    onPointerUp: () => {
      const m = wind.current?.minutes ?? 0;
      down.current = null;
      if (wind.current) show(null);
      set(m);
    },
    onPointerCancel: () => {
      down.current = null;
      if (wind.current) show(null);
    },
  };

  /* The same with the keyboard. */
  const byKeys = (minutes: number) => {
    const m = Math.min(720, Math.max(0, minutes));
    setKeys(m);
    if (!m) return show(null);
    const w = new Winding(0, 0);
    w.turned = m * 6;
    show(w);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
    if (by) byKeys(keys + by);
    else if (e.key === "Enter" && keys) {
      byKeys(0);
      set(keys);
    } else if (e.key === "Escape" && keys) byKeys(0);
    else return;
    e.preventDefault();
  };

  return (
    <div className="relative touch-pan-y" {...pull}>
      <svg ref={svg} viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={says} className="clock-face" data-empty={!timers.length || undefined} data-focus={focus || undefined}>
        <circle cx={MIDDLE} cy={MIDDLE} r={FACE} fill="var(--surface)" stroke="var(--border)" />
        <g stroke="var(--text)" strokeLinecap="round">{TICKS}</g>
        <g className="arcs" fill="none" strokeWidth={5} strokeLinecap="round">
          {[...shown].reverse().map((t) => (
            <g key={t.id} data-at={t.id} stroke={TONES[tones[t.id] ?? 1]} opacity={t.left === null ? 1 : 0.35}>
              <circle cx={MIDDLE} cy={MIDDLE} pathLength={360} />
              <circle cx={MIDDLE} cy={MIDDLE} pathLength={360} />
            </g>
          ))}
        </g>
        <g data-at="wind" fill="none" stroke="var(--accent)" strokeWidth={7} strokeLinecap="round">
          <circle cx={MIDDLE} cy={MIDDLE} r={RING} opacity={0} />
          <circle cx={MIDDLE} cy={MIDDLE} r={RING} pathLength={360} opacity={0} />
          <path fill="var(--accent)" stroke="none" opacity={0.12} />
        </g>
        {/* The next alarm, if this face shows the hour it's in. */}
        {alarmAt !== null && alarmAt - Date.now() < 12 * HOUR && (() => {
          const [x, y] = onCircle(hands(alarmAt).hour, 102);
          return <circle cx={x} cy={y} r={4.5} fill="var(--accent)" />;
        })()}
        <g stroke="var(--text)" strokeLinecap="round">
          <line data-at="hour" x1={MIDDLE} y1={MIDDLE} x2={MIDDLE} y2={MIDDLE - 68} strokeWidth={7} />
          <line data-at="minute" x1={MIDDLE} y1={MIDDLE} x2={MIDDLE} y2={MIDDLE - 100} strokeWidth={4.5} />
          <line data-at="second" x1={MIDDLE} y1={MIDDLE + 20} x2={MIDDLE} y2={MIDDLE - 106} strokeWidth={1.8} stroke="var(--accent)" />
        </g>
        <circle cx={MIDDLE} cy={MIDDLE} r={5.5} fill="var(--accent)" />
        <g data-at="knob" className="knob" aria-hidden>
          <circle r={13} fill="var(--bg)" />
          <circle r={9} fill="var(--accent)" />
          <circle className="halo" r={15} fill="none" stroke="var(--ring)" strokeWidth={2} />
        </g>
        <circle className="edge" cx={MIDDLE} cy={MIDDLE} r={157} fill="none" stroke="transparent" strokeWidth={58} pointerEvents="stroke" />
      </svg>
      <div ref={grip} className="clock-grip" aria-hidden />
      <div
        role="slider"
        tabIndex={0}
        aria-label="Wind up a timer"
        aria-valuemin={0}
        aria-valuemax={720}
        aria-valuenow={keys}
        aria-valuetext={keys ? `${length(keys * 60_000)}. Enter starts it` : "Nothing"}
        className="sr-only"
        onKeyDown={onKeyDown}
        onFocus={(e) => setFocus(e.currentTarget.matches(":focus-visible"))}
        onBlur={() => {
          setFocus(false);
          if (keys) byKeys(0);
        }}
      />
    </div>
  );
}
