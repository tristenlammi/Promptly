import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";

import { daysBetween, parseDay } from "@/items/ui/format";

import type { ChartData, ChartPoint } from "./say";

const L = 4;
const T = 24;
const B = 26;

/**
 * One chart for everything: a smoothed line with its readings as small dots,
 * bars from nought, a bar from low to high (blood pressure), or dots. It
 * draws itself once; a finger or a pointer over it says each day's number.
 * The words above it and "All entries" say the same to who can't see it.
 */
export function Chart({ data, height, label }: { data: ChartData; height: number; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [at, setAt] = useState<ChartPoint | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const look = () => setW(Math.round(el.clientWidth));
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => setAt(null), [data]);

  const { points: P, trend, kind } = data;
  const g = useMemo(() => {
    const top = Math.max(...P.map((p) => p.v), ...trend.map((p) => p.v));
    const low = Math.min(...P.map((p) => p.lo ?? p.v), ...trend.map((p) => p.v));
    let lo = data.from ?? low;
    let hi = data.to ?? top;
    // Lines worth seeing come into view, unless that would squash the rest flat.
    const near = Math.max((hi - lo) * 1.2, Math.abs(hi) * 0.03);
    for (const y of [data.goal?.y, ...(data.ticks ?? []).map((t) => t.y), ...(data.band ?? [])]) {
      if (y === undefined) continue;
      if (y < lo && lo - y <= near) lo = y;
      if (y > hi && y - hi <= near) hi = y;
    }
    const pad = (hi - lo) * 0.12 || Math.max(1, Math.abs(hi) * 0.02);
    const inner = [lo, hi];
    if (kind !== "bars") lo -= pad;
    return { lo, hi: hi + pad, inner };
  }, [P, trend, data, kind]);

  // The plain scale: the lowest and the highest that were there.
  const ticks = useMemo(() => {
    if (data.ticks) return data.ticks;
    if (kind === "bars") {
      const best = P.reduce<ChartPoint | null>((a, p) => (!a || p.v > a.v ? p : a), null);
      return best ? [{ y: best.v, says: best.says }] : [];
    }
    const by = (pick: (a: ChartPoint, b: ChartPoint) => boolean) => P.reduce<ChartPoint | null>((a, p) => (!a || pick(p, a) ? p : a), null);
    const most = by((a, b) => a.v > b.v);
    const least = by((a, b) => a.v < b.v);
    return [most && { y: most.v, says: most.says }, least && least.v !== most?.v && { y: least.v, says: least.says }].filter(Boolean) as { y: number; says: string }[];
  }, [data.ticks, P, kind]);

  // Room at the right for the longest word that stands there.
  const longest = Math.max(0, ...[...ticks, ...(data.goal ? [data.goal] : [])].map((t) => t.says.length));
  const R = Math.max(38, Math.min(76, longest * 7 + 14));
  const days = Math.max(1, daysBetween(data.start, data.end));
  const x = (day: string) => L + 6 + (daysBetween(data.start, day) / days) * (w - L - R - 12);
  const y = (v: number) => T + ((g.hi - v) / (g.hi - g.lo)) * (height - T - B);
  const bw = Math.max(1.5, Math.min(12, ((w - L - R) / (data.weekly ? (days + 1) / 7 : days + 1)) * 0.62));
  const last = P.length - 1;
  const short = (day: string) => (day === data.end ? "Today" : parseDay(day).toLocaleDateString("en-GB", { day: "numeric", month: "short" }));

  const onMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (!P.length || !w) return;
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setAt(P.reduce((b, q) => (Math.abs(x(q.day) - px) < Math.abs(x(b.day) - px) ? q : b)));
  };

  // Labels that would lie on each other: the later one gives way.
  const taken: number[] = [];
  const free = (at: number) => {
    if (taken.some((t) => Math.abs(t - at) < 14)) return false;
    taken.push(at);
    return true;
  };
  const goalY = data.goal && data.goal.y >= g.lo && data.goal.y <= g.hi ? data.goal : null;
  if (goalY) free(y(goalY.y));

  return (
    <div ref={box} className="he-chart" style={{ height }} onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setAt(null)} onPointerCancel={() => setAt(null)}>
      {!P.length ? (
        <p className="grid h-full place-items-center text-sm text-[var(--text-muted)]">Nothing in this time</p>
      ) : (
        w > 0 && (
          // A new time to look back over draws itself anew.
          <svg key={`${data.start}${kind}`} height={height} viewBox={`0 0 ${w} ${height}`} role="img" aria-label={label}>
            {data.band && data.band[1] > g.lo && data.band[0] < g.hi && (
              <rect className="he-fade" x={L} width={w - L - R} y={y(Math.min(g.hi, data.band[1]))} height={y(Math.max(g.lo, data.band[0])) - y(Math.min(g.hi, data.band[1]))} rx={6} fill="var(--highlight-soft)" />
            )}
            {ticks.map((t) =>
              t.y > g.lo && t.y < g.hi && (!goalY || Math.abs(y(goalY.y) - y(t.y)) > 2) ? (
                <g key={t.y}>
                  <line x1={L} x2={w - R} y1={y(t.y)} y2={y(t.y)} stroke="var(--border)" />
                  {free(y(t.y)) && (
                    <text x={w - R + 8} y={y(t.y) + 4}>
                      {t.says}
                    </text>
                  )}
                </g>
              ) : null,
            )}
            {goalY && (
              <>
                <line x1={L} x2={w - R} y1={y(goalY.y)} y2={y(goalY.y)} stroke="var(--highlight)" strokeWidth={1.5} strokeDasharray="2 5" strokeLinecap="round" />
                <text x={w - R + 8} y={y(goalY.y) + 4}>
                  {goalY.says}
                </text>
              </>
            )}
            {P.map((p, i) => {
              const on = i === last;
              if (kind === "line") return <circle key={i} className="he-fade" cx={x(p.day)} cy={y(p.v)} r={days > 100 ? 1.4 : 2.2} fill="var(--highlight)" />;
              if (kind === "dots") return <circle key={i} className="he-fade" cx={x(p.day)} cy={y(p.v)} r={days > 100 ? 2 : 3.6} fill="var(--he-c)" opacity={on ? 1 : 0.55} />;
              if (kind === "bars")
                return <rect key={i} className="he-up" style={{ animationDelay: `${Math.min(400, i * 8)}ms` }} x={x(p.day) - bw / 2} y={y(p.v)} width={bw} height={Math.max(0, height - B - y(p.v))} rx={Math.min(4, bw / 2)} fill={on ? "var(--he-c)" : "color-mix(in srgb, var(--he-c) 45%, transparent)"} />;
              return <line key={i} className="he-up" x1={x(p.day)} x2={x(p.day)} y1={y(p.v)} y2={y(p.lo ?? p.v)} stroke={on ? "var(--he-c)" : "color-mix(in srgb, var(--he-c) 45%, transparent)"} strokeWidth={Math.min(7, Math.max(2.4, bw * 1.6))} strokeLinecap="round" />;
            })}
            {trend.length > 1 && <path className="he-draw" pathLength={1} d={`M${trend.map((p) => `${x(p.day).toFixed(1)} ${y(p.v).toFixed(1)}`).join("L")}`} fill="none" stroke="var(--he-c)" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />}
            {trend.length > 0 && <circle className="he-fade" cx={x(trend[trend.length - 1].day)} cy={y(trend[trend.length - 1].v)} r={5} fill="var(--he-c)" stroke="var(--he-on)" strokeWidth={2} />}
            {at && <line x1={x(at.day)} x2={x(at.day)} y1={T - 6} y2={height - B} stroke="var(--highlight)" />}
            <text x={L} y={height - 5}>
              {short(data.start)}
            </text>
            <text x={w - R} y={height - 5} textAnchor="end">
              Today
            </text>
          </svg>
        )
      )}
      {at && (
        <div className="he-tip" style={{ left: Math.min(w - 66, Math.max(66, x(at.day))) }}>
          <span>{data.weekly ? `Week of ${short(at.day)}` : short(at.day)}</span> {at.says}
        </div>
      )}
    </div>
  );
}
