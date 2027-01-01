import { useEffect, useRef, useState, type CSSProperties } from "react";

import { fmtTime, parseDay } from "@/items/ui/format";

import { Face } from "./Face";
import { minutes, type Day, type Span } from "./glance";

/*
 * The small pictures of Now. Each takes its colour from the tile it is in
 * (``--he-c``), and an empty day is a small dot. The words beside them say
 * the same, so to a screen reader they're not there.
 */

/** "11:24 pm", as the clock stood where they were. */
export const wall = (iso: string) => fmtTime(iso.slice(0, 16));
const letter = (day: string) => parseDay(day).toLocaleDateString(undefined, { weekday: "narrow" });
const wait = (i: number): CSSProperties => ({ animationDelay: `${i * 30}ms` });

function Letters({ days }: { days: Day[] }) {
  return (
    <div className="he-letters">
      {days.map((d, i) => (
        <span key={d.day} data-on={i === days.length - 1 || undefined}>
          {letter(d.day)}
        </span>
      ))}
    </div>
  );
}

/** A bar for each of the seven days. */
export function Bars7({ days, h = 56, letters = false, on = 6 }: { days: Day[]; h?: number; letters?: boolean; on?: number }) {
  const top = Math.max(1, ...days.map((d) => d.v ?? 0));
  return (
    <div aria-hidden>
      <div className="he-7 items-end" style={{ height: h }}>
        {days.map((d, i) => (d.v ? <i key={d.day} className="he-bar he-up" data-on={i === on || undefined} style={{ height: Math.max(5, (d.v / top) * h), ...wait(i) }} /> : <i key={d.day} className="he-none" />))}
      </div>
      {letters && <Letters days={days} />}
    </div>
  );
}

/** From low to high for each day, with a dot for what it was at rest. */
export function Ranges7({ days, h = 56, dot = true, on = 6, letters = false }: { days: Day[]; h?: number; dot?: boolean; on?: number; letters?: boolean }) {
  const all = days.flatMap((d) => (d.v === null ? [] : [d.v, d.lo ?? d.v, d.hi ?? d.v]));
  const lo = Math.min(...all);
  const span = Math.max(1, Math.max(...all) - lo);
  const y = (v: number) => ((v - lo) / span) * (h - 12);
  const row = (
    <div className="he-7" style={{ height: h }} aria-hidden>
      {days.map((d, i) =>
        d.v === null ? (
          <i key={d.day} className="he-none self-end" />
        ) : (
          <span key={d.day} className="he-range he-fade" data-on={i === on || undefined}>
            {d.lo !== undefined && d.hi !== undefined && <i style={{ bottom: y(d.lo), height: y(d.hi) - y(d.lo) + 12 }} />}
            {(dot || d.lo === undefined) && <b style={{ bottom: y(d.v) }} />}
          </span>
        ),
      )}
    </div>
  );
  return letters ? (
    <div aria-hidden>
      {row}
      <Letters days={days} />
    </div>
  ) : (
    row
  );
}

/** A face for each day. */
export function Faces7({ days, size = 24, on = 6 }: { days: Day[]; size?: number; on?: number }) {
  return (
    <div className="he-7 items-center" style={{ minHeight: size }} aria-hidden>
      {days.map((d, i) =>
        d.v === null ? (
          <i key={d.day} className="he-none" />
        ) : (
          <span key={d.day} className="he-face he-fade" data-on={i === on || undefined}>
            <Face value={d.v} size={size} />
          </span>
        ),
      )}
    </div>
  );
}

/** How wide it is, to draw in real pixels. */
export function useWide(): [React.RefObject<HTMLDivElement>, number] {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [box, w];
}

/** A thin line through points ``x`` 0 to 1, in the width there is. */
export function Line({ points, h = 34 }: { points: { x: number; v: number }[]; h?: number }) {
  const [box, w] = useWide();
  const lo = Math.min(...points.map((p) => p.v));
  const span = Math.max(...points.map((p) => p.v)) - lo;
  const at = points.map((p) => [6 + p.x * (w - 12), span ? h - 7 - ((p.v - lo) / span) * (h - 14) : h / 2]);
  return (
    <div ref={box} style={{ height: h }} aria-hidden>
      {w > 0 && points.length > 0 && (
        <svg width={w} height={h} className="block overflow-visible">
          <polyline className="he-draw" pathLength={1} points={at.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")} fill="none" stroke="var(--he-c)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          {at.map(([x, y], i) => (i === at.length - 1 ? <circle key={i} cx={x} cy={y} r={5} fill="var(--he-c)" stroke="var(--he-on)" strokeWidth={2} /> : at.length < 8 ? <circle key={i} cx={x} cy={y} r={3} fill="var(--he-c)" /> : null))}
        </svg>
      )}
    </div>
  );
}

/** The night in one bar, with what each colour is. */
export function Phases({ parts, h = 44 }: { parts: { id: string; name: string; min: number }[]; h?: number }) {
  return (
    <div>
      <div className="he-phases" style={{ height: h }} aria-hidden>
        {parts.map((p) => (
          <i key={p.id} data-p={p.id} style={{ flexGrow: p.min }} />
        ))}
      </div>
      <dl className="he-legend">
        {parts.map((p) => (
          <div key={p.id}>
            <dt>
              <i data-p={p.id} aria-hidden />
              {p.name}
            </dt>
            <dd>{minutes(p.min)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** "11 pm", or "23:00" where the clock has 24 hours. */
export const oclock = (h: number) => {
  const says = new Date(2026, 0, 2, ((h % 24) + 24) % 24).toLocaleTimeString(undefined, { hour: "numeric" }).toLowerCase();
  return /^\d+$/.test(says) ? `${says}:00` : says;
};

/**
 * Nights hung on the clock: where a bar begins they fell asleep, where it ends
 * they were up. ``days`` are the days on it, the oldest first.
 */
export function Nights({ spans, days, top, bottom, h, scale = true, on, says, onPick }: { spans: Span[]; days: string[]; top: number; bottom: number; h: number; scale?: boolean; on?: number; says?: (day: string) => string; onPick?: (day: string) => void }) {
  const [at, setAt] = useState<number | null>(null);
  const place = new Map(days.map((d, i) => [d, i]));
  const y = (t: number) => ((t - top) / Math.max(1, bottom - top)) * 100;
  const step = bottom - top > 14 ? 6 : 3;
  const marks = Array.from({ length: 24 }, (_, i) => Math.ceil(top / step) * step + i * step).filter((t) => t > top && t < bottom);
  const has = new Set(spans.map((s) => s.day));
  const lit = on ?? days.length - 1;
  const short = (day: string) => (day === days[days.length - 1] ? "Today" : parseDay(day).toLocaleDateString("en-GB", { day: "numeric", month: "short" }));
  const move = says && ((e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt(Math.min(days.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * days.length))));
  });
  return (
    <div className={scale ? "he-nights" : undefined} aria-hidden>
      <div className="he-sky" style={{ height: h }} onPointerMove={move} onPointerDown={move} onPointerLeave={says && (() => setAt(null))} onPointerCancel={says && (() => setAt(null))} onClick={onPick && (() => at !== null && has.has(days[at]) && onPick(days[at]))} data-pick={onPick ? "" : undefined}>
        {scale &&
          marks.map((t) => (
            <hr key={t} style={{ top: `${y(t)}%` }}/>
          ))}
        {spans.map((s, i) => {
          const n = place.get(s.day);
          return n === undefined ? null : <i key={`${s.day}${i}`} className="he-hang" data-on={n === lit || n === at || undefined} style={{ left: `${((n + 0.5) / days.length) * 100}%`, top: `${y(s.from)}%`, height: `${y(s.to) - y(s.from)}%`, width: `min(18px, ${62 / days.length}%)`, animationDelay: `${Math.min(400, n * 14)}ms` }} />;
        })}
        {days.length <= 7 && days.map((d, n) => (has.has(d) ? null : <i key={d} className="he-none absolute bottom-0.5 -translate-x-1/2" style={{ left: `${((n + 0.5) / days.length) * 100}%` }} />))}
        {at !== null && says?.(days[at]) && (
          <div className="he-tip" style={{ left: `clamp(70px, ${((at + 0.5) / days.length) * 100}%, calc(100% - 70px))`, top: -22 }}>
            <span>{short(days[at])}</span> {says(days[at])}
          </div>
        )}
      </div>
      {scale && (
        <>
          <div className="he-hours">
            {marks.map((t) => (
              <span key={t} style={{ top: `${y(t)}%` }}>
                {oclock(t)}
              </span>
            ))}
          </div>
          <div className="he-ends">
            <span>{short(days[0])}</span>
            <span>Today</span>
          </div>
        </>
      )}
    </div>
  );
}
