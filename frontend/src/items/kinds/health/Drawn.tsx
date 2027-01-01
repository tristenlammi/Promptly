import { useId, useMemo, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";

import type { Through } from "./api";
import { oclock, useWide } from "./small";
import { blocksOf, clock, LANES, nearest, nightMarks, pieces, STAGE_NAME, type Mark, type Stretch } from "./through";

/*
 * The pictures of a night and of a day: the phases one after the other, a
 * heart rate by the minute, steps by the hour. Their numbers are in words on
 * the same page, so to a screen reader they're one image.
 */

const pct = (v: number) => `${(v * 100).toFixed(2)}%`;

/** Times under a picture, the first and last at its ends. */
export function Marks({ marks, total }: { marks: Mark[]; total: number }) {
  return (
    <div className="he-marks" aria-hidden>
      {marks.map((m) => (
        <span key={m.at} data-end={m.at <= 0 ? "a" : m.at >= total ? "z" : undefined} style={{ left: pct(m.at / total) }}>
          {m.says}
        </span>
      ))}
    </div>
  );
}
const DAY_MARKS: Mark[] = [0, 6, 12, 18, 24].map((h) => ({ at: h * 60, says: oclock(h) }));

/** The night: four lanes, and where they were in them. ``names`` is the large one, which also answers to a finger. */
export function Hypnogram({ through, start, lane, names = false, label }: { through: Through; start: number; lane: number; names?: boolean; label?: string }) {
  const [box, w] = useWide();
  const [on, setOn] = useState<number | null>(null);
  const { blocks, total } = useMemo(() => blocksOf(through), [through]);
  const marks = useMemo(() => nightMarks(start, total), [start, total]);
  const x = (m: number) => (m / total) * w;
  const y = (i: number) => i * lane + lane * 0.2;
  const move = (e: RPointerEvent<HTMLDivElement>) => {
    const m = ((e.clientX - e.currentTarget.getBoundingClientRect().left) / w) * total;
    const i = blocks.findIndex((b) => m < b.to);
    setOn(i < 0 ? blocks.length - 1 : i);
  };
  const b = on === null ? null : blocks[on];
  return (
    <div className="he-hyp" data-names={names || undefined}>
      {names && (
        <div className="he-lanes" aria-hidden>
          {LANES.map((l) => (
            <span key={l} style={{ height: lane }}>
              {STAGE_NAME[l]}
            </span>
          ))}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div ref={box} className="relative" style={{ height: lane * 4, touchAction: names ? "pan-y" : undefined }} {...(names ? { onPointerMove: move, onPointerDown: move, onPointerLeave: () => setOn(null), onPointerCancel: () => setOn(null) } : {})}>
          {w > 0 && (
            <svg width={w} height={lane * 4} className="he-wipe block overflow-visible" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
              {names && [1, 2, 3].map((i) => <line key={i} x1={0} x2={w} y1={i * lane} y2={i * lane} stroke="var(--line)" />)}
              {blocks.map((k, i) => {
                if (!i || !k.joined) return null;
                const [a, z] = [LANES.indexOf(blocks[i - 1].id), LANES.indexOf(k.id)].sort((p, q) => p - q);
                return <line key={i} x1={x(k.from)} x2={x(k.from)} y1={(a + 0.5) * lane} y2={(z + 0.5) * lane} stroke="var(--text-muted)" strokeOpacity={0.3} strokeWidth={1.5} />;
              })}
              {blocks.map((k, i) => (
                <rect key={i} data-s={k.id} opacity={on === null || on === i ? 1 : 0.45} x={x(k.from) + 0.5} y={y(LANES.indexOf(k.id))} width={Math.max(3, x(k.to - k.from) - 1)} height={lane * 0.6} rx={Math.min(5, lane * 0.25, Math.max(3, x(k.to - k.from) - 1) / 2)} />
              ))}
            </svg>
          )}
          {b && (
            <div className="he-tip" style={{ top: -30, left: `clamp(96px, ${x((b.from + b.to) / 2)}px, calc(100% - 96px))` }}>
              <span>{STAGE_NAME[b.id]}</span> {clock(start + b.from)} to {clock(start + b.to)}
            </div>
          )}
        </div>
        <Marks marks={marks} total={total} />
      </div>
    </div>
  );
}

/**
 * A heart rate by the minute. ``of`` is how many minutes wide it is: a day,
 * or a night. With ``onAt`` a finger or a pointer over it picks a minute.
 */
export function Beats({ values, of, h, bands = [], ticks, dot, on, onAt, marks, label }: {
  values: number[];
  of: number;
  h: number;
  bands?: Stretch[];
  /** Lines with their number at the right. */
  ticks?: boolean;
  /** The minute that has a dot. */
  dot?: number | null;
  on?: number | null;
  onAt?: (minute: number | null) => void;
  marks?: Mark[];
  label?: string;
}) {
  const [box, w] = useWide();
  const id = useId();
  const g = useMemo(() => {
    const some = values.filter(Boolean);
    const min = Math.min(...some);
    const max = Math.max(...some);
    const lo = ticks ? Math.min(50, Math.floor((min - 4) / 10) * 10) : min - 3;
    const hi = ticks ? Math.max(100, Math.ceil((max + 4) / 10) * 10) : Math.max(max + 3, lo + 24);
    return { lo, hi, lines: pieces(values, w > 0 ? Math.max(1, Math.round((of / w) * (ticks ? 0.7 : 1))) : 1) };
  }, [values, of, w, ticks]);
  const x = (m: number) => (m / of) * w;
  const y = (v: number) => h - ((v - g.lo) / (g.hi - g.lo)) * h;
  const pick = onAt && ((e: RPointerEvent<HTMLDivElement>) => onAt(nearest(values, Math.round(((e.clientX - e.currentTarget.getBoundingClientRect().left) / Math.max(1, w)) * of), 40)));
  const at = on ?? dot ?? null;
  return (
    <div style={{ paddingRight: ticks ? 34 : 0 }}>
      <div ref={box} className={onAt ? "he-scrub" : "relative"} style={{ height: h }} onPointerMove={pick} onPointerDown={pick} onPointerLeave={onAt && (() => onAt(null))} onPointerCancel={onAt && (() => onAt(null))}>
        {w > 0 && (
          <svg width={w} height={h} className="block overflow-visible" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
            <defs>
              <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="var(--he-c)" stopOpacity={0.26} />
                <stop offset="1" stopColor="var(--he-c)" stopOpacity={0} />
              </linearGradient>
            </defs>
            {bands.map((b, i) => (
              <rect key={i} data-band={b.hue} x={x(b.from)} y={0} width={Math.max(3, x(b.to - b.from))} height={h} rx={Math.min(8, Math.max(3, x(b.to - b.from)) / 2)} />
            ))}
            {ticks &&
              Array.from({ length: 9 }, (_, i) => i * 30)
                .filter((t) => t > g.lo && t < g.hi)
                .map((t) => (
                  <g key={t}>
                    <line x1={0} x2={w} y1={y(t)} y2={y(t)} stroke="var(--line)" />
                    <text x={w + 8} y={y(t) + 4} className="he-tick">
                      {t}
                    </text>
                  </g>
                ))}
            {g.lines.map((p, i) => {
              if (p.length === 1) return <circle key={i} cx={x(p[0].at)} cy={y(p[0].v)} r={1.2} fill="var(--he-c)" />;
              const d = `M${p.map((q) => `${x(q.at).toFixed(1)} ${y(q.v).toFixed(1)}`).join("L")}`;
              return (
                <g key={i}>
                  <path className="he-fade" d={`${d}L${x(p[p.length - 1].at).toFixed(1)} ${h}L${x(p[0].at).toFixed(1)} ${h}Z`} fill={`url(#${id})`} />
                  <path className="he-draw" pathLength={1} d={d} fill="none" stroke="var(--he-c)" strokeWidth={ticks ? 1.7 : 1.5} strokeLinejoin="round" />
                </g>
              );
            })}
            {on != null && <line x1={x(on)} x2={x(on)} y1={0} y2={h} stroke="var(--text)" strokeOpacity={0.5} strokeWidth={1.5} />}
            {at !== null && values[at] > 0 && <circle cx={x(at)} cy={y(values[at])} r={5} fill="var(--he-c)" stroke="var(--he-on)" strokeWidth={2} />}
          </svg>
        )}
      </div>
      <Marks marks={marks ?? DAY_MARKS} total={of} />
    </div>
  );
}

/** Each hour's steps. ``until`` is the hour it is now; after it there is nothing yet. */
export function Hours({ values, h, pick = false }: { values: number[]; h: number; pick?: boolean }) {
  const [on, setOn] = useState<number | null>(null);
  const top = Math.max(1, ...values);
  const move = pick ? (e: RPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setOn(Math.min(23, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * 24))));
  } : undefined;
  return (
    <div aria-hidden className="relative">
      <div className="he-hoursteps" style={{ height: h }} onPointerMove={move} onPointerDown={move} onPointerLeave={pick ? () => setOn(null) : undefined} onPointerCancel={pick ? () => setOn(null) : undefined}>
        {Array.from({ length: 24 }, (_, i) => (
          <i key={i} className="he-up" data-some={values[i] ? "" : undefined} data-dim={on !== null && on !== i ? "" : undefined} style={{ height: values[i] ? Math.max(5, (values[i] / top) * h) : 4, animationDelay: `${i * 14}ms` }} />
        ))}
      </div>
      {on !== null && (
        <div className="he-tip" style={{ top: -30, left: `clamp(70px, ${pct((on + 0.5) / 24)}, calc(100% - 70px))` }}>
          <span>{oclock(on)}</span> {(values[on] ?? 0).toLocaleString()}
        </div>
      )}
      <Marks marks={DAY_MARKS} total={1440} />
    </div>
  );
}

/** Where a number is in what's usual for them. */
export function Usual({ value, band }: { value: number; band: { low: number; high: number } }) {
  const middle = (band.low + band.high) / 2;
  const half = Math.max(1e-6, (band.high - band.low) / 2);
  const reach = Math.max(half * 2.6, Math.abs(value - middle) * 1.15);
  const at = (v: number) => (v - middle + reach) / (2 * reach);
  return (
    <span className="he-usual" aria-hidden>
      <i style={{ left: pct(at(band.low)), right: pct(1 - at(band.high)) }} />
      <b style={{ left: pct(at(value)) }} />
    </span>
  );
}

/** A small card: a name, a number, and a line about it. */
export function Small({ name, children, note, hue, onClick, extra }: { name: string; children: ReactNode; note?: string; hue?: string; onClick?: () => void; extra?: ReactNode }) {
  const inside = (
    <>
      <span className="he-label">{name}</span>
      <b className="he-num">{children}</b>
      {extra}
      {note && <span className="he-second">{note}</span>}
    </>
  );
  return onClick ? (
    <button type="button" className="he-small-card" data-hue={hue} onClick={onClick}>
      {inside}
    </button>
  ) : (
    <div className="he-small-card" data-hue={hue}>
      {inside}
    </div>
  );
}
