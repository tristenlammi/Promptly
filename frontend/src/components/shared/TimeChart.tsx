import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as Press, type ReactNode } from "react";

import { cn } from "@/utils/cn";

import { curve, daysOf, marks, momentWords, nearest, reach, runs, spanWords, stretches, times, type Stretch, type TimeData } from "./overTime";
import "./timeChart.css";

/**
 * A graph over time: the last day, a week, a month. A line (with the lowest
 * and highest of each hour or day around it, when a point stands for one),
 * bars for amounts, or a strip of when something was on or open.
 *
 *   <TimeChart data={data} label="Garage, temperature" says={(v) => `${v}°`} size="card" onPress={open} />
 *
 * It fills the box it is in, which needs a height. A finger or a pointer
 * along it says the value and the time there; so do the arrow keys. Its
 * lowest and highest are marked, and all of it is said in words to who can't
 * see it.
 *
 * size     "mini" is only the shape; "card" has times under it; "full" has
 *          numbers beside it as well.
 * least    a line is never drawn closer than this from bottom to top.
 * onPress  pressed, not dragged along: a graph on a card opens the card.
 */
export function TimeChart({
  data,
  label,
  says,
  states = ["On", "Off"],
  size = "card",
  least = 0,
  onPress,
  busy,
}: {
  data: TimeData;
  label: string;
  /** A value in words. */
  says: (v: number) => string;
  /** What a strip says when it is on, and when it isn't. */
  states?: [string, string];
  size?: "mini" | "card" | "full";
  least?: number;
  onPress?: () => void;
  /** Newer ones are on their way: it stays, a little fainter. */
  busy?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const look = () => setRoom((r) => (r.w === el.clientWidth && r.h === el.clientHeight ? r : { w: el.clientWidth, h: el.clientHeight }));
    look();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const Draw = data.kind === "steps" ? Strips : Graph;
  return (
    <div ref={box} className="tc" data-size={size} data-kind={data.kind} data-busy={busy || undefined}>
      {room.w > 40 && room.h > 12 && <Draw data={data} label={label} says={says} states={states} size={size} least={least} onPress={onPress} {...room} />}
      <p className="sr-only">{summary(data, says, states)}</p>
    </div>
  );
}

type Drawn = { data: TimeData; label: string; says: (v: number) => string; states: [string, string]; size: "mini" | "card" | "full"; least: number; onPress?: () => void; w: number; h: number };

/** All of it, in words. */
export function summary(data: TimeData, says: (v: number) => string, states: [string, string]): string {
  if (data.kind === "steps") {
    const on = stretches(data).filter((s) => s.on);
    if (on.length === 0) return `${states[1]} all this time.`;
    return `${states[0]} ${on.length === 1 ? "once" : `${on.length} times`}, for ${spanWords(on.reduce((n, s) => n + s.to - s.from, 0))} in all. Last: ${momentWords(on[on.length - 1].from, 0)}.`;
  }
  const known = data.points.filter((p) => p[1] !== null);
  if (known.length === 0) return "Nothing is known from this time.";
  const last = known[known.length - 1];
  if (data.kind === "bars") {
    const most = known.reduce((a, p) => (p[1]! > a[1]! ? p : a));
    return `${says(known.reduce((n, p) => n + p[1]!, 0))} in all. Most: ${says(most[1]!)}, ${momentWords(most[0], data.step)}.`;
  }
  return [data.low && `Lowest ${says(data.low[1])}, ${momentWords(data.low[0], data.step)}.`, data.high && `Highest ${says(data.high[1])}, ${momentWords(data.high[0], data.step)}.`, `Last ${says(last[1]!)}.`].filter(Boolean).join(" ");
}

/** What a finger, a pointer and the arrow keys do, the same on every graph: they choose one of ``n`` things. */
function useAlong({ n, pick, onPress, off }: { n: number; /** The one at this place, or -1. */ pick: (x: number, y: number) => number; onPress?: () => void; off: boolean }) {
  const [at, setAt] = useState(-1);
  const down = useRef<{ x: number; y: number; id: number; along: boolean } | null>(null);
  const here = at < n ? at : -1;
  if (off) return { at: -1, props: {} };
  const look = (e: Press<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt(pick(e.clientX - r.left, e.clientY - r.top));
  };
  const props = {
    onPointerDown: (e: Press<HTMLElement>) => {
      down.current = { x: e.clientX, y: e.clientY, id: e.pointerId, along: false };
      if (e.pointerType === "mouse") look(e);
    },
    onPointerMove: (e: Press<HTMLElement>) => {
      const d = down.current;
      if (e.pointerType === "mouse") return look(e);
      if (!d || d.id !== e.pointerId) return;
      if (!d.along && Math.abs(e.clientX - d.x) > 5) {
        d.along = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      if (d.along) look(e);
    },
    onPointerLeave: (e: Press<HTMLElement>) => e.pointerType === "mouse" && setAt(-1),
    onPointerUp: (e: Press<HTMLElement>) => {
      const d = down.current;
      if (e.pointerType !== "mouse" && d?.along) setAt(-1);
    },
    onPointerCancel: () => {
      down.current = null;
      setAt(-1);
    },
    onClick: (e: React.MouseEvent) => {
      const d = down.current;
      down.current = null;
      if (d?.along || (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8)) return;
      onPress?.();
    },
    onBlur: () => setAt(-1),
    onKeyDown: (e: KeyboardEvent) => {
      if (onPress && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        return onPress();
      }
      const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -Math.ceil(n / 8), PageUp: Math.ceil(n / 8) }[e.key];
      if (by === undefined && e.key !== "Home" && e.key !== "End") return;
      e.preventDefault();
      const from = here < 0 ? n - 1 : here;
      setAt(e.key === "Home" ? 0 : e.key === "End" ? n - 1 : here < 0 ? from : Math.max(0, Math.min(n - 1, from + by!)));
    },
  };
  return { at: here, props };
}

function Along({ label, now, at, n, along, w, h, children }: { label: string; now: string; at: number; n: number; along: object; w: number; h: number; children: ReactNode }) {
  return (
    <div role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={Math.max(0, n - 1)} aria-valuenow={at < 0 ? Math.max(0, n - 1) : at} aria-valuetext={now} className="tc-in" style={{ width: w, height: h }} {...along}>
      {children}
    </div>
  );
}

function Tip({ x, w, strong, children }: { x: number; w: number; strong: ReactNode; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  const [half, setHalf] = useState(60);
  useEffect(() => {
    const by = (el.current?.offsetWidth ?? 0) / 2;
    if (by && Math.abs(by - half) > 1) setHalf(by);
  });
  return (
    <div ref={el} aria-hidden className="tc-tip" style={{ left: Math.max(half, Math.min(w - half, x)) }}>
      <b>{strong}</b> {children}
    </div>
  );
}

// ------------------------------------------------------------------ a line, or bars

function Graph({ data, label, says, size, least, onPress, w, h }: Drawn) {
  const { points: P, step, kind } = data;
  const mini = size === "mini";
  const full = size === "full";
  const bars = kind === "bars";
  // Bars are whole hours or days: the first and the last of them too.
  const start = bars && P.length ? Math.min(data.start, P[0][0]) : data.start;
  const end = bars && P.length ? Math.max(data.end, P[P.length - 1][0] + step) : data.end;
  const [lo, hi] = useMemo(() => reach(data, least), [data, least]);
  const lines = useMemo(() => (full ? marks(lo, hi) : []), [full, lo, hi]);
  // Room above for what the pointer says, below for the times, beside for the numbers.
  const [T, B] = mini ? [5, 5] : [bars ? 18 : 26, bars ? 22 : 38];
  const R = full ? Math.max(30, ...lines.map((v) => says(v).length * 7 + 12)) : mini || !bars ? 7 : 2;
  const L = mini || !bars ? 3 : 0;
  const x = (t: number) => L + ((t - start) / (end - start || 1)) * (w - L - R);
  const y = (v: number) => T + ((hi - v) / (hi - lo || 1)) * (h - T - B);
  const mid = step / 2;
  const { at, props } = useAlong({ n: P.length, pick: (px) => nearest(P, start + ((px - L) / (w - L - R)) * (end - start), step), onPress, off: mini });
  const parts = useMemo(() => runs(P), [P]);
  const known = P.filter((p) => p[1] !== null);
  const last = known[known.length - 1];
  const here = at >= 0 && P[at]?.[1] !== null ? P[at] : null;
  const words = (p: (typeof P)[number]) => {
    const more = step && !bars && typeof p[2] === "number" && typeof p[3] === "number" && says(p[2]) !== says(p[3]) ? `, ${says(p[2])} to ${says(p[3])}` : "";
    return `${momentWords(p[0], step)}${more}`;
  };
  const under = mini || h < 74 ? [] : times(start, end, w - R);
  const wide = Math.max(1.5, Math.min(24, (step / (end - start)) * (w - L - R) - 2));
  /** The lowest and the highest, said where they are; not on top of the end, where the number is anyway. */
  const ends = !mini && !bars && h >= 96 && data.low && data.high && says(data.low[1]) !== says(data.high[1]) ? ([[data.high, -9], [data.low, 17]] as const).filter(([p]) => !last || x(last[0]) - x(p[0]) > 34 || says(p[1]) !== says(last[1]!)) : [];

  const drawing = (
    <svg width={w} height={h} aria-hidden key={`${kind}${Math.round((end - start) / 3600)}`}>
      {lines.map((v) => (
        <g key={v}>
          <line className="tc-line" x1={0} x2={w - R} y1={y(v)} y2={y(v)} />
          <text x={w} y={y(v) + 4} textAnchor="end">
            {says(v)}
          </text>
        </g>
      ))}
      {bars && <line className="tc-line" x1={0} x2={w - R} y1={y(0)} y2={y(0)} />}
      {bars
        ? P.map((p, i) => {
            if (p[1] === null || p[1] <= 0) return null;
            const [bx, by] = [x(p[0] + mid) - wide / 2, y(p[1])];
            const tall = y(0) - by;
            const r = Math.min(4, wide / 2, tall);
            return <path key={p[0]} className="tc-bar" data-at={i === at || undefined} data-last={p === last || undefined} d={`M${bx} ${by + tall}v${-(tall - r)}q0 ${-r} ${r} ${-r}h${wide - 2 * r}q${r} 0 ${r} ${r}v${tall - r}z`} />;
          })
        : parts.map((part) => {
            const xy = part.map((p): [number, number] => [x(p[0] + mid), y(p[1]!)]);
            const band = part.length > 1 && typeof part[0][2] === "number";
            const top = curve(xy);
            const wash = band
              ? `${curve(part.map((p) => [x(p[0] + mid), y(p[3] ?? p[1]!)]))}L${curve(part.map((p): [number, number] => [x(p[0] + mid), y(p[2] ?? p[1]!)]).reverse()).slice(1)}Z`
              : `${top}L${xy[xy.length - 1][0].toFixed(1)} ${h - B + (mini ? 5 : 14)}L${xy[0][0].toFixed(1)} ${h - B + (mini ? 5 : 14)}Z`;
            return (
              <g key={part[0][0]}>
                {part.length > 1 && <path className="tc-wash" data-band={band || undefined} d={wash} />}
                <path className="tc-ink" pathLength={1} d={part.length > 1 ? top : `${top}h0.1`} />
              </g>
            );
          })}
      {under.map(({ t, says: s }) => {
        const tx = x(bars && step >= 86_400 ? t + mid : t);
        const half = s.length * 3.4;
        return tx - half < 0 || tx + half > w - R + 6 ? null : (
          <text key={t} x={tx} y={h - 4} textAnchor="middle">
            {s}
          </text>
        );
      })}
      {ends.map(([p, by]) => {
        const s = says(p[1]);
        const [px, half] = [x(p[0] + mid), s.length * 3.6];
        return (
          <g key={by} className="tc-end">
            <circle cx={px} cy={y(p[1])} r={2.5} />
            <text x={Math.max(half, Math.min(w - R - half, px))} y={y(p[1]) + by} textAnchor="middle">
              {s}
            </text>
          </g>
        );
      })}
      {!bars && last && !here && <circle className="tc-dot" cx={x(last[0] + mid)} cy={y(last[1]!)} r={mini ? 3.5 : 4.5} />}
      {here && !bars && (
        <>
          <line className="tc-cross" x1={x(here[0] + mid)} x2={x(here[0] + mid)} y1={T - 4} y2={h - B + 14} />
          <circle className="tc-dot" cx={x(here[0] + mid)} cy={y(here[1]!)} r={5} />
        </>
      )}
    </svg>
  );
  if (mini) return drawing;
  return (
    <Along label={`${label}. Move along it with the arrow keys`} now={here ? `${says(here[1]!)}, ${words(here)}` : last ? `${says(last[1]!)}, ${words(last)}` : "Nothing"} at={at} n={P.length} along={props} w={w} h={h}>
      {drawing}
      {here && (
        <Tip x={x(here[0] + mid)} w={w} strong={says(here[1]!)}>
          {words(here)}
        </Tip>
      )}
    </Along>
  );
}

// ------------------------------------------------------------------ when it was on

function Strips({ data, label, states, size, onPress, w, h }: Drawn) {
  const { start, end } = data;
  const mini = size === "mini";
  const all = useMemo(() => stretches(data), [data]);
  const week = end - start > 2 * 86_400;
  const days = week ? daysOf(start, end) : [{ from: start, to: end, says: "" }];
  const [T, B, L] = [mini ? 0 : 26, mini ? 0 : 20, week ? 38 : 0];
  const row = (h - T - B) / days.length;
  const tall = Math.max(4, Math.min(week ? 18 : 34, row - (week ? 5 : 0)));
  const x = (t: number, d: { from: number; to: number }) => L + ((t - d.from) / (d.to - d.from)) * (w - L);
  const { at, props } = useAlong({
    n: all.length,
    pick: (px, py) => {
      const d = days[Math.max(0, Math.min(days.length - 1, Math.floor((py - T) / row)))];
      const t = d.from + ((px - L) / (w - L)) * (d.to - d.from);
      // A few pixels beside a short one still means that one.
      const by = ((d.to - d.from) / (w - L)) * 5;
      const near = all.findIndex((s) => s.on && s.from - by <= t && s.to + by >= t);
      return near >= 0 ? near : all.findIndex((s) => s.from <= t && s.to >= t);
    },
    onPress,
    off: mini,
  });
  const here = at >= 0 ? all[at] : null;
  const say = (s: Stretch) => (s.on === null ? "Not answering" : states[s.on ? 0 : 1]);
  const words = (s: Stretch) => `${momentWords(s.from, 0)} to ${s.to >= end - 90 ? "now" : momentWords(s.to, 0)}, ${spanWords(s.to - s.from)}`;
  const day = here ? days.find((d) => here.from < d.to && here.to > d.from)! : null;
  const middle = here && day ? (x(Math.max(here.from, day.from), day) + x(Math.min(here.to, day.to), day)) / 2 : 0;
  const hours = week ? [0, 6, 12, 18].map((n) => ({ t: days[0].from + n * 3600, d: days[0] })) : [];
  const under = mini ? [] : week ? hours.map(({ t, d }) => ({ px: x(t, d), says: times(days[0].from - 1, days[0].to, w)[(t - d.from) / 21_600]?.says ?? "" })) : times(start, end, w).map(({ t, says }) => ({ px: x(t, days[0]), says }));
  const drawing = (
    <svg width={w} height={h} aria-hidden>
      {days.map((d, i) => {
        const top = T + i * row + (row - tall) / 2;
        const [a, b] = [x(Math.max(start, d.from), d), x(Math.min(end, d.to), d)];
        return (
          <g key={d.from}>
            {week && (
              <text x={0} y={top + tall / 2 + 4}>
                {d.says}
              </text>
            )}
            <rect className="tc-track" x={a} width={Math.max(0, b - a)} y={top} height={tall} rx={Math.min(6, tall / 2)} />
            {all.map((s, n) => {
              if (!s.on || s.to <= d.from || s.from >= d.to) return null;
              const [from, to] = [x(Math.max(s.from, d.from), d), x(Math.min(s.to, d.to), d)];
              return <rect key={s.from} className="tc-on" data-at={n === at || undefined} data-last={(n === all.length - 1 && i === days.length - 1) || undefined} x={from} width={Math.max(2.5, to - from)} y={top} height={tall} rx={Math.min(4, tall / 2, Math.max(2.5, to - from) / 2)} />;
            })}
          </g>
        );
      })}
      {under.map(({ px, says }, i) => (px - says.length * 3.4 < (week ? L - 12 : 0) || px + says.length * 3.4 > w ? null : <text key={i} x={px} y={h - 4} textAnchor="middle">{says}</text>))}
    </svg>
  );
  if (mini) return drawing;
  const lastOne = all[all.length - 1];
  return (
    <Along label={`${label}. Move along it with the arrow keys`} now={here ? `${say(here)}, ${words(here)}` : lastOne ? `${say(lastOne)}, ${words(lastOne)}` : "Nothing"} at={at} n={all.length} along={props} w={w} h={h}>
      {drawing}
      {here && (
        <Tip x={middle} w={w} strong={say(here)}>
          {words(here)}
        </Tip>
      )}
    </Along>
  );
}

/** The same as a list, for who would rather read it. */
export function TimeList({ data, says, states = ["On", "Off"], className }: { data: TimeData; says: (v: number) => string; states?: [string, string]; className?: string }) {
  let rows: [string, string][];
  if (data.kind === "steps") rows = stretches(data).filter((s) => s.on).map((s): [string, string] => [`${momentWords(s.from, 0)} to ${s.to >= data.end - 90 ? "now" : momentWords(s.to, 0)}`, `${states[0]}, ${spanWords(s.to - s.from)}`]);
  else if (data.step) rows = data.points.filter((p) => p[1] !== null).map((p): [string, string] => [momentWords(p[0], data.step), `${says(p[1]!)}${data.kind === "line" && typeof p[2] === "number" && typeof p[3] === "number" ? `, ${says(p[2])} to ${says(p[3])}` : ""}`]);
  else {
    // Every hour, as it was then.
    rows = [];
    for (let t = Math.ceil(data.start / 3600) * 3600; t <= data.end; t += 3600) {
      const was = data.points.reduce<(typeof data.points)[number] | null>((a, p) => (p[0] <= t ? p : a), null);
      if (was && was[1] !== null) rows.push([momentWords(t, 3600), says(was[1])]);
    }
  }
  return (
    <table className={cn("tc-list", className)}>
      <tbody>
        {rows.reverse().map(([when, what], i) => (
          <tr key={i}>
            <th scope="row">{when}</th>
            <td>{what}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
