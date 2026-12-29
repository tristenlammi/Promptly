import { useId, useState, type PointerEvent } from "react";

/** A few numbers as a line, the last one marked. */
export function Spark({ values }: { values: number[] }) {
  const [w, h, pad] = [84, 28, 4];
  const lo = Math.min(...values);
  const span = Math.max(...values) - lo;
  const at = (v: number, i: number): [number, number] => [pad + (i / Math.max(1, values.length - 1)) * (w - 2 * pad), span ? h - pad - ((v - lo) / span) * (h - 2 * pad) : h / 2];
  const pts = values.map(at);
  const [x, y] = pts[pts.length - 1];
  return (
    <svg className="wk-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <polyline points={pts.map((p) => p.map((n) => n.toFixed(1)).join(",")).join(" ")} />
      <circle cx={x} cy={y} r="3.5" />
    </svg>
  );
}

export interface Dot {
  day: string;
  say: string;
  y: number;
}

/** One lift over time. A finger or the mouse on it says what a point was. */
export function Chart({ dots, show, label }: { dots: Dot[]; show: (y: number) => string; label: string }) {
  const id = useId();
  const [on, setOn] = useState<number | null>(null);
  const [w, h, top, foot, left] = [600, 220, 30, 26, 4];
  const ys = dots.map((d) => d.y);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const span = hi - lo || 1;
  const t = dots.map((d) => Date.parse(`${d.day}T12:00:00Z`));
  const wide = t[t.length - 1] - t[0] || 1;
  const pts = dots.map((d, i): [number, number] => [left + 8 + ((t[i] - t[0]) / wide) * (w - 2 * left - 16), top + (1 - (hi === lo ? 0.5 : (d.y - lo) / span)) * (h - top - foot - 8)]);
  const find = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * w;
    let best = 0;
    pts.forEach((p, i) => {
      if (Math.abs(p[0] - x) < Math.abs(pts[best][0] - x)) best = i;
    });
    setOn(best);
  };
  const i = on ?? dots.length - 1;
  const [x, y] = pts[i];
  const line = pts.map((p) => p.map((n) => n.toFixed(1)).join(",")).join(" ");
  return (
    <figure className="wk-chart" aria-labelledby={id}>
      <figcaption id={id}>
        <b>{show(dots[i].y)}</b>
        <span>{dots[i].say}</span>
      </figcaption>
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label} onPointerMove={find} onPointerDown={find} onPointerLeave={() => setOn(null)}>
        <line x1={left} x2={w - left} y1={h - foot} y2={h - foot} />
        <polyline points={line} pathLength={1} />
        {on !== null && <line className="wk-at" x1={x} x2={x} y1={y + 8} y2={h - foot} />}
        <circle cx={x} cy={y} r="6" />
      </svg>
    </figure>
  );
}
